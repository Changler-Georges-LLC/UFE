import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import {
  accounts,
  AgreementDirection,
  InformalAgreement,
  informalAgreements,
  InformalSettlement,
  informalSettlements,
  journalEntries,
  journalLines,
  User,
} from '../db/schema';
import { AccountsService } from '../ledger/accounts.service';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { initialVisibility } from '../ledger/chart';

/** How the agreement began, which decides the other side of its opening entry. */
export type AgreementOrigin =
  /** Money moved through one of your accounts: received from them (you owe) or handed over (they owe). */
  | { kind: 'money'; accountId: string }
  /** It predates UFE: an opening balance. */
  | { kind: 'opening' }
  /** You owe because they paid for something of yours: the expense it was. */
  | { kind: 'expense'; categoryAccountId: string };

export interface AgreementInput {
  direction: AgreementDirection;
  counterparty: string;
  amountMinor: string;
  startedOn: string;
  promisedOn: string;
  origin: AgreementOrigin;
  note?: string;
}

export interface AgreementView {
  id: string;
  direction: AgreementDirection;
  counterparty: string;
  accountId: string;
  amountMinor: string;
  /** What is still owed, from the ledger. */
  outstandingMinor: string;
  startedOn: string;
  promisedOn: string;
  promiseChanges: number;
  /** `open` until the promise passes, `overdue` after it, `settled` once nothing is owed. */
  state: 'open' | 'overdue' | 'settled';
  note: string | null;
  settlements: { id: string; settledOn: string; amountMinor: string; moneyAccountId: string; entryId: string; reversalEntryId: string | null }[];
  createdAt: string;
}

/** An agreement as it counts toward available money. */
export interface AgreementDue {
  id: string;
  direction: AgreementDirection;
  counterparty: string;
  promisedOn: string;
  outstandingMinor: string;
  overdue: boolean;
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** What each agreement's account says is still owed: credits less debits for a payable, the other way for a receivable. */
async function outstandingByAccount(db: Pick<Database, 'select'>, accountIds: string[]): Promise<Map<string, bigint>> {
  if (accountIds.length === 0) return new Map();
  const rows = await db
    .select({
      account: journalLines.accountId,
      net: sql<string>`coalesce(sum(case when ${journalLines.direction} = 'credit' then ${journalLines.amountMinor} else -${journalLines.amountMinor} end), 0)::text`,
    })
    .from(journalLines)
    .where(inArray(journalLines.accountId, accountIds))
    .groupBy(journalLines.accountId);
  return new Map(rows.map((r) => [r.account, BigInt(r.net)]));
}

/**
 * FR-057 for available money: what you owe counts once its promise falls within the horizon — overdue
 * included, it is still owed — and what you are owed counts only while its promise is still ahead. A
 * promise already broken is not money you can count on.
 */
export async function agreementsDue(db: Pick<Database, 'select'>, spaceId: string, today: string, horizonEnd: string): Promise<AgreementDue[]> {
  const rows = await db.select().from(informalAgreements).where(eq(informalAgreements.spaceId, spaceId));
  if (rows.length === 0) return [];
  const net = await outstandingByAccount(
    db,
    rows.map((r) => r.accountId),
  );
  const out: AgreementDue[] = [];
  for (const r of rows) {
    const credit = net.get(r.accountId) ?? 0n;
    const owed = r.direction === 'i_owe' ? credit : -credit;
    if (owed <= 0n || r.promisedOn > horizonEnd) continue;
    const overdue = r.promisedOn < today;
    if (r.direction === 'owed_to_me' && overdue) continue;
    out.push({ id: r.id, direction: r.direction, counterparty: r.counterparty, promisedOn: r.promisedOn, outstandingMinor: owed.toString(), overdue });
  }
  return out.sort((a, b) => a.promisedOn.localeCompare(b.promisedOn));
}

function settleHash(agreementId: string, input: { amountMinor?: string; moneyAccountId: string; settledOn?: string }): string {
  return createHash('sha256')
    .update(JSON.stringify(['settle', agreementId, input.amountMinor ?? null, input.moneyAccountId, input.settledOn ?? null]))
    .digest('hex');
}

/**
 * US-026 / FR-056, FR-057. Money between people, recorded so it is not invisible: what you owe a
 * person and what a person owes you, each with a promise date and no interest. Settling moves money
 * through the ledger, in part or in full.
 */
@Injectable()
export class InformalService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly accountsService: AccountsService,
  ) {}

  async create(actor: User, spaceId: string, idempotencyKey: string, input: AgreementInput): Promise<AgreementView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space);
    const [replay] = await this.db
      .select()
      .from(informalAgreements)
      .where(and(eq(informalAgreements.spaceId, spaceId), eq(informalAgreements.idempotencyKey, idempotencyKey)));
    if (replay) return (await this.views([replay], today))[0]!;

    if (input.promisedOn < input.startedOn) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'promise_before_start', 'It cannot be promised back before it began.');
    }
    const owes = input.direction === 'i_owe';
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const group = chart.find((a) => a.templateKey === (owes ? 'group_liability' : 'group_asset'));
    const equity = chart.find((a) => a.templateKey === 'opening_balance') ?? chart.find((a) => a.templateKey === 'owner_capital');
    if (!group || !equity) throw new Error(`space ${spaceId} chart is missing what an agreement needs`);
    let other: string;
    if (input.origin.kind === 'money') {
      const moneyId = input.origin.accountId;
      const money = chart.find((a) => a.id === moneyId);
      if (!money) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
      if (!money.moneyKind || money.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'Money moves through cash, a bank or a card.');
      }
      other = money.id;
    } else if (input.origin.kind === 'expense') {
      if (!owes) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'origin_not_allowed', 'Someone paying for you is a debt you owe, not one owed to you.');
      }
      const categoryId = input.origin.categoryAccountId;
      const category = chart.find((a) => a.id === categoryId);
      if (!category) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
      if (category.type !== 'expense' || category.isGroup || category.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_expense', 'What they paid for is an expense category in use.');
      }
      other = category.id;
    } else {
      other = equity.id;
    }
    const amount = BigInt(input.amountMinor);

    try {
      const id = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [account] = await tx
          .insert(accounts)
          .values({
            spaceId,
            parentId: group.id,
            code: await this.accountsService.nextCode(tx, spaceId, owes ? '2' : '1'),
            type: owes ? 'liability' : 'asset',
            name: owes ? `Debo a ${input.counterparty}` : `${input.counterparty} me debe`,
            visibility: initialVisibility(space.kind, null),
            ownerUserId: actor.id,
            currency: space.functionalCurrency,
            createdAt: now,
          })
          .returning();
        // You owe: Dr what you got (money, the expense, or opening equity) · Cr the payable.
        // You are owed: Dr the receivable · Cr what you gave (money or opening equity).
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.startedOn,
            description: owes ? `Préstamo de ${input.counterparty}` : `Préstamo a ${input.counterparty}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:agreement`,
            requestHash: 'informal-opening',
            actorUserId: actor.id,
            createdAt: now,
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: owes ? other : account!.id, direction: 'debit', amountMinor: amount },
          { entryId: entry!.id, lineNo: 2, accountId: owes ? account!.id : other, direction: 'credit', amountMinor: amount },
        ]);
        const [row] = await tx
          .insert(informalAgreements)
          .values({
            spaceId,
            direction: input.direction,
            counterparty: input.counterparty,
            accountId: account!.id,
            amountMinor: amount,
            startedOn: input.startedOn,
            promisedOn: input.promisedOn,
            note: input.note ?? null,
            actorUserId: actor.id,
            idempotencyKey,
            createdAt: now,
          })
          .returning();
        return row!.id;
      });
      const [row] = await this.db.select().from(informalAgreements).where(eq(informalAgreements.id, id));
      return (await this.views([row!], today))[0]!;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db
          .select()
          .from(informalAgreements)
          .where(and(eq(informalAgreements.spaceId, spaceId), eq(informalAgreements.idempotencyKey, idempotencyKey)));
        if (winner) return (await this.views([winner], today))[0]!;
      }
      throw dbRefusal(err) ?? err;
    }
  }

  async list(userId: string, spaceId: string): Promise<AgreementView[]> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db
      .select()
      .from(informalAgreements)
      .where(eq(informalAgreements.spaceId, spaceId))
      .orderBy(asc(informalAgreements.promisedOn), asc(informalAgreements.createdAt));
    return this.views(rows, this.today(space));
  }

  /** Paid back, in part or in full — through one of your money accounts. Never more than is owed. */
  async settle(
    actor: User,
    spaceId: string,
    idempotencyKey: string,
    agreementId: string,
    input: { amountMinor?: string; moneyAccountId: string; settledOn?: string },
  ): Promise<AgreementView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space);
    const agreement = await this.agreement(spaceId, agreementId);
    const hash = settleHash(agreementId, input);
    const [replay] = await this.db
      .select()
      .from(informalSettlements)
      .where(and(eq(informalSettlements.spaceId, spaceId), eq(informalSettlements.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== hash) {
        throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different payment.');
      }
      return (await this.views([agreement], today))[0]!;
    }
    const [money] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, input.moneyAccountId), eq(accounts.spaceId, spaceId)));
    if (!money) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
    if (!money.moneyKind || money.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'Money moves through cash, a bank or a card.');
    }
    const owes = agreement.direction === 'i_owe';

    try {
      await this.db.transaction(async (tx: Tx) => {
        // Locking the agreement's account serialises its payments, so two can never both take the last of it.
        await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, agreement.accountId)).for('update');
        const credit = (await outstandingByAccount(tx, [agreement.accountId])).get(agreement.accountId) ?? 0n;
        const owed = owes ? credit : -credit;
        if (owed <= 0n) throw new AppError(HttpStatus.CONFLICT, 'already_settled', 'Nothing is owed on this any more.');
        const amount = input.amountMinor ? BigInt(input.amountMinor) : owed;
        if (amount > owed) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'settlement_exceeds_owed', 'More than is owed cannot be paid.', { owedMinor: owed.toString() });
        }
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.settledOn ?? today,
            description: owes ? `Pago a ${agreement.counterparty}` : `Pago de ${agreement.counterparty}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:settle`,
            requestHash: hash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        // You pay back: Dr the payable · Cr money. They pay you: Dr money · Cr the receivable.
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: owes ? agreement.accountId : money.id, direction: 'debit', amountMinor: amount },
          { entryId: entry!.id, lineNo: 2, accountId: owes ? money.id : agreement.accountId, direction: 'credit', amountMinor: amount },
        ]);
        await tx.insert(informalSettlements).values({
          spaceId,
          agreementId,
          settledOn: input.settledOn ?? today,
          moneyAccountId: money.id,
          amountMinor: amount,
          entryId: entry!.id,
          actorUserId: actor.id,
          idempotencyKey,
          requestHash: hash,
          createdAt: this.clock.now(),
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db
          .select()
          .from(informalSettlements)
          .where(and(eq(informalSettlements.spaceId, spaceId), eq(informalSettlements.idempotencyKey, idempotencyKey)));
        if (winner && winner.requestHash === hash) return (await this.views([agreement], today))[0]!;
      }
      throw dbRefusal(err) ?? err;
    }
    return (await this.views([agreement], today))[0]!;
  }

  /** People renegotiate: a new promise date, counted so a moved promise is visible. */
  async repromise(actor: User, spaceId: string, agreementId: string, promisedOn: string): Promise<AgreementView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const agreement = await this.agreement(spaceId, agreementId);
    if (promisedOn < agreement.startedOn) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'promise_before_start', 'It cannot be promised back before it began.');
    }
    if (promisedOn === agreement.promisedOn) return (await this.views([agreement], this.today(space)))[0]!;
    const [row] = await this.db
      .update(informalAgreements)
      .set({ promisedOn, promiseChanges: agreement.promiseChanges + 1 })
      .where(eq(informalAgreements.id, agreementId))
      .returning();
    return (await this.views([row!], this.today(space)))[0]!;
  }

  // ---------------------------------------------------------------------------------------------

  private async agreement(spaceId: string, agreementId: string): Promise<InformalAgreement> {
    const [row] = await this.db
      .select()
      .from(informalAgreements)
      .where(and(eq(informalAgreements.id, agreementId), eq(informalAgreements.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'agreement_not_found', 'No agreement with this id in the space.');
    return row;
  }

  private today(space: { timezone: string }): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
  }

  private async views(rows: InformalAgreement[], today: string): Promise<AgreementView[]> {
    if (rows.length === 0) return [];
    const net = await outstandingByAccount(
      this.db,
      rows.map((r) => r.accountId),
    );
    const settlements: InformalSettlement[] = await this.db
      .select()
      .from(informalSettlements)
      .where(
        inArray(
          informalSettlements.agreementId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(desc(informalSettlements.settledOn), desc(informalSettlements.createdAt));
    const reversals = settlements.length
      ? await this.db
          .select({ id: journalEntries.id, reverses: journalEntries.reversesEntryId })
          .from(journalEntries)
          .where(
            inArray(
              journalEntries.reversesEntryId,
              settlements.map((s) => s.entryId),
            ),
          )
      : [];
    const reversedBy = new Map(reversals.map((r) => [r.reverses!, r.id]));
    return rows.map((r) => {
      const credit = net.get(r.accountId) ?? 0n;
      const owed = r.direction === 'i_owe' ? credit : -credit;
      return {
        id: r.id,
        direction: r.direction,
        counterparty: r.counterparty,
        accountId: r.accountId,
        amountMinor: r.amountMinor.toString(),
        outstandingMinor: (owed > 0n ? owed : 0n).toString(),
        startedOn: r.startedOn,
        promisedOn: r.promisedOn,
        promiseChanges: r.promiseChanges,
        state: owed <= 0n ? 'settled' : r.promisedOn < today ? 'overdue' : 'open',
        note: r.note,
        settlements: settlements
          .filter((s) => s.agreementId === r.id)
          .map((s) => ({
            id: s.id,
            settledOn: s.settledOn,
            amountMinor: s.amountMinor.toString(),
            moneyAccountId: s.moneyAccountId,
            entryId: s.entryId,
            reversalEntryId: reversedBy.get(s.entryId) ?? null,
          })),
        createdAt: r.createdAt.toISOString(),
      };
    });
  }
}
