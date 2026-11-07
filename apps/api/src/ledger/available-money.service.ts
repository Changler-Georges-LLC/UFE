import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, Hold, holds, MoneyKind, User } from '../db/schema';
import { addDays, expectedBetween } from '../income/schedule';
import { AgreementDue, agreementsDue } from '../obligations/informal.service';
import { DueInstance, instancesBetween, isOpen } from '../obligations/instances';
import { SpacesService } from '../spaces/spaces.service';
import { AccountView, LedgerService } from './ledger.service';
import { RequestDb } from '../db/request-db';
import { PurchasesService } from '../business/purchases.service';
import { SalesService } from '../business/sales.service';

export type Horizon = 'now' | 'month' | 'all';

export interface ComponentAccount {
  id: string;
  templateKey: string | null;
  name: string | null;
  moneyKind: MoneyKind | null;
  balanceMinor: string;
}

export interface HoldView {
  id: string;
  name: string;
  amountMinor: string;
  expiresOn: string;
  accountId: string | null;
  active: boolean;
  releasedAt: string | null;
}

export interface AvailableComponent {
  key: 'cash' | 'banks' | 'receivables' | 'commitments' | 'holds';
  /** +1 adds to available money, -1 takes from it. */
  sign: 1 | -1;
  amountMinor: string;
  /** False while the records behind this component do not exist yet in the product. */
  connected: boolean;
  accounts?: ComponentAccount[];
  holds?: HoldView[];
  /** The obligation instances behind `commitments`: still owed and due by the end of the horizon. */
  obligations?: DueInstance[];
  /** US-026: informal agreements behind `receivables` (owed to you) or `commitments` (you owe). */
  agreements?: AgreementDue[];
  /** US-044: a business's open supplier bills behind `commitments`, due by the end of the horizon (late ones included). */
  bills?: { id: string; reference: string | null; supplierName: string; dueOn: string; outstandingMinor: string }[];
  /** US-041: a business's open invoices behind `receivables`, due within the horizon and not yet late. */
  invoices?: { id: string; reference: string; customerName: string | null; dueOn: string; outstandingMinor: string }[];
}

export interface Exclusion {
  key: 'savings' | 'credit_cards' | 'archived' | 'expected_income';
  amountMinor: string;
  accounts: ComponentAccount[];
}

export interface AvailableMoney {
  horizon: Horizon;
  currency: string;
  /** The period this figure speaks for (NFR-15): from today to `through`, or with no end. */
  asOf: string;
  through: string | null;
  totalMinor: string;
  components: AvailableComponent[];
  /** What was deliberately left out, each with its amount (FR-035: the exclusion is stated). */
  excluded: Exclusion[];
  coverage: { includedAccounts: number; activeHolds: number };
  confidence: { level: 'complete' | 'partial'; reasons: string[] };
}

/** What counts as spendable money now; savings are set aside and a card is borrowed money. */
const SPENDABLE_BANK_KINDS: ReadonlySet<MoneyKind> = new Set(['bank', 'debit_card', 'prepaid', 'payment']);

const pick = (a: AccountView): ComponentAccount => ({
  id: a.id,
  templateKey: a.templateKey,
  name: a.name,
  moneyKind: a.moneyKind,
  balanceMinor: a.balanceMinor,
});
const sum = (list: { balanceMinor: string }[]) => list.reduce((s, a) => s + BigInt(a.balanceMinor), 0n);

const holdView = (h: Hold, today: string): HoldView => ({
  id: h.id,
  name: h.name,
  amountMinor: h.amountMinor.toString(),
  expiresOn: h.expiresOn,
  accountId: h.accountId,
  active: !h.releasedAt && h.expiresOn >= today,
  releasedAt: h.releasedAt?.toISOString() ?? null,
});

/**
 * US-016 / FR-031–FR-035: "Disponible real", the signature figure. For a horizon it is cash plus
 * confirmed receivables due in it, minus committed obligations due in it, minus active holds.
 * Every component opens to what is behind it, a negative result is shown as negative (AC-03.5),
 * and what is left out is named rather than silently dropped.
 */
@Injectable()
export class AvailableMoneyService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly ledger: LedgerService,
    private readonly requestDb: RequestDb,
    private readonly sales: SalesService,
    private readonly purchases: PurchasesService,
  ) {}

  async compute(userId: string, spaceId: string, horizon: Horizon): Promise<AvailableMoney> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return this.requestDb.forSpace(space.kind, async () => {
      const today = this.today(space.timezone);
      const all = (await this.ledger.listAccounts(userId, spaceId)).filter((a) => a.moneyKind && !a.isGroup);
      const live = all.filter((a) => !a.archived);

      const cash = live.filter((a) => a.moneyKind === 'cash');
      const banks = live.filter((a) => a.moneyKind && SPENDABLE_BANK_KINDS.has(a.moneyKind));
      const savings = live.filter((a) => a.moneyKind === 'savings');
      const cards = live.filter((a) => a.moneyKind === 'credit_card');
      const archived = all.filter((a) => a.archived);

      const holdRows = await this.db.select().from(holds).where(eq(holds.spaceId, spaceId)).orderBy(desc(holds.createdAt));
      const activeHolds = holdRows.map((h) => holdView(h, today)).filter((h) => h.active);
      const held = activeHolds.reduce((s, h) => s + BigInt(h.amountMinor), 0n);

      // AC-05.6: exactly the obligations due within the horizon reduce it — those already overdue
      // included, because they are still owed. With no end, a year ahead.
      const horizonEnd = horizon === 'now' ? today : horizon === 'month' ? this.endOfMonth(today) : addDays(today, 365);
      const owed = (await instancesBetween(this.db, spaceId, addDays(today, -180), horizonEnd, today)).filter(isOpen);
      // FR-057: money between people. What you owe joins the commitments; what you are owed is a
      // receivable while its promise is still ahead.
      const agreements = await agreementsDue(this.db, spaceId, today, horizonEnd);
      const payables = agreements.filter((a) => a.direction === 'i_owe');
      const owedToMe = agreements.filter((a) => a.direction === 'owed_to_me');
      // US-041: a business's invoices count the same way — owed, due in the horizon, not yet late.
      const invoices =
        space.kind === 'business'
          ? (await this.sales.openInvoices(spaceId, horizonEnd))
              .filter((i) => i.dueOn! >= today)
              .map((i) => ({ id: i.id, reference: i.reference, customerName: i.customerName, dueOn: i.dueOn!, outstandingMinor: i.outstandingMinor }))
          : [];
      const receivables =
        owedToMe.reduce((s, a) => s + BigInt(a.outstandingMinor), 0n) + invoices.reduce((s, i) => s + BigInt(i.outstandingMinor), 0n);
      // US-044: a business's supplier bills are commitments like any obligation — late ones included,
      // because they are still owed.
      const bills =
        space.kind === 'business'
          ? (await this.purchases.openBills(spaceId, horizonEnd)).map((b) => ({ id: b.id, reference: b.reference, supplierName: b.supplierName, dueOn: b.dueOn, outstandingMinor: b.outstandingMinor }))
          : [];
      const commitments =
        owed.reduce((s, i) => s + BigInt(i.amountMinor), 0n) +
        payables.reduce((s, a) => s + BigInt(a.outstandingMinor), 0n) +
        bills.reduce((s, b) => s + BigInt(b.outstandingMinor), 0n);

      const total = sum(cash) + sum(banks) + receivables - commitments - held;
      const through = horizon === 'now' ? today : horizon === 'month' ? this.endOfMonth(today) : null;
      // FR-040: what you expect is stated beside the figure and never added to it. With no end, a year ahead.
      const expected = await expectedBetween(this.db, spaceId, today, through ?? addDays(today, 365));

      return {
        horizon,
        currency: space.functionalCurrency,
        asOf: today,
        through,
        totalMinor: total.toString(),
        components: [
          { key: 'cash', sign: 1, amountMinor: sum(cash).toString(), connected: true, accounts: cash.map(pick) },
          { key: 'banks', sign: 1, amountMinor: sum(banks).toString(), connected: true, accounts: banks.map(pick) },
          { key: 'receivables', sign: 1, amountMinor: receivables.toString(), connected: true, agreements: owedToMe, invoices },
          { key: 'commitments', sign: -1, amountMinor: commitments.toString(), connected: true, obligations: owed, agreements: payables, bills },
          { key: 'holds', sign: -1, amountMinor: held.toString(), connected: true, holds: activeHolds },
        ],
        excluded: [
          { key: 'savings', amountMinor: sum(savings).toString(), accounts: savings.map(pick) },
          { key: 'credit_cards', amountMinor: sum(cards).toString(), accounts: cards.map(pick) },
          { key: 'archived', amountMinor: sum(archived).toString(), accounts: archived.map(pick) },
          // FR-040 / AC-04.2: expected income never counts; its amount is named so the leaving-out is visible.
          { key: 'expected_income', amountMinor: expected.toString(), accounts: [] },
        ],
        coverage: { includedAccounts: cash.length + banks.length, activeHolds: activeHolds.length },
        // Invoices (US-041) and supplier bills (US-044) are both counted now.
        confidence: { level: 'complete', reasons: [] },
      };
    });
  }

  async createHold(
    actor: User,
    spaceId: string,
    idempotencyKey: string,
    input: { name: string; amountMinor: string; expiresOn: string; accountId?: string },
  ): Promise<HoldView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space.timezone);
    const [replay] = await this.db
      .select()
      .from(holds)
      .where(and(eq(holds.spaceId, spaceId), eq(holds.idempotencyKey, idempotencyKey)));
    if (replay) return holdView(replay, today);

    if (input.expiresOn < today) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'hold_already_expired', 'A hold must last until today or later.');
    }
    if (input.accountId) {
      const [account] = await this.db
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, input.accountId), eq(accounts.spaceId, spaceId)));
      if (!account || !account.moneyKind) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A hold sits on one of your money accounts.');
      }
    }
    const [row] = await this.db
      .insert(holds)
      .values({
        spaceId,
        accountId: input.accountId ?? null,
        name: input.name,
        amountMinor: BigInt(input.amountMinor),
        expiresOn: input.expiresOn,
        actorUserId: actor.id,
        idempotencyKey,
        createdAt: this.clock.now(),
      })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      const [winner] = await this.db
        .select()
        .from(holds)
        .where(and(eq(holds.spaceId, spaceId), eq(holds.idempotencyKey, idempotencyKey)));
      return holdView(winner!, today);
    }
    return holdView(row, today);
  }

  /** Ends a hold early, for instance when the deposit comes back before its expiry. */
  async releaseHold(actor: User, spaceId: string, holdId: string): Promise<HoldView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const [row] = await this.db
      .select()
      .from(holds)
      .where(and(eq(holds.id, holdId), eq(holds.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'hold_not_found', 'No hold with this id in the space.');
    if (row.releasedAt) return holdView(row, this.today(space.timezone));
    const [updated] = await this.db
      .update(holds)
      .set({ releasedAt: this.clock.now() })
      .where(eq(holds.id, holdId))
      .returning();
    return holdView(updated!, this.today(space.timezone));
  }

  async listHolds(userId: string, spaceId: string): Promise<HoldView[]> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db
      .select()
      .from(holds)
      .where(eq(holds.spaceId, spaceId))
      .orderBy(desc(holds.createdAt))
      .limit(100);
    return rows.map((h) => holdView(h, this.today(space.timezone)));
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }

  private endOfMonth(today: string): string {
    const [y, m] = today.split('-').map(Number) as [number, number];
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${today.slice(0, 7)}-${String(last).padStart(2, '0')}`;
  }
}
