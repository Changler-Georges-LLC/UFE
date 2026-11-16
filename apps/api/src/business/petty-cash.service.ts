import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import {
  Account,
  accounts,
  CashCountReason,
  cashCounts,
  journalEntries,
  journalLines,
  PettyCashFund,
  pettyCashFunds,
  PettyCashMovementKind,
  pettyCashMovements,
  User,
} from '../db/schema';
import { AccountsService } from '../ledger/accounts.service';
import { initialVisibility } from '../ledger/chart';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

export interface FundInput {
  name: string;
  floatMinor: string;
  /** The cash or bank account the float is paid in from. */
  fromAccountId: string;
  establishedOn?: string;
}

export interface DisbursementInput {
  amountMinor: string;
  expenseAccountId: string;
  description: string;
  paidOn?: string;
}

export interface TopUpInput {
  fromAccountId: string;
  /** Defaults to what brings the fund back to its float. */
  amountMinor?: string;
  toppedUpOn?: string;
}

export interface FundView {
  id: string;
  name: string;
  accountId: string;
  floatMinor: string;
  /** What the books say is in the box. */
  balanceMinor: string;
  /** Spent since the fund was last paid in (float or top-up). */
  spentSinceTopUpMinor: string;
  /** What a top-up would take to bring it back to the float; zero when it is full. */
  toRestoreMinor: string;
  /** FR-099: the last physical count, and its difference — never silently absorbed. */
  lastCount: { date: string; expectedMinor: string; countedMinor: string; varianceMinor: string; reason: CashCountReason | null } | null;
}

export interface PettyCashMovementView {
  id: string;
  kind: PettyCashMovementKind;
  movedOn: string;
  /** Signed: money into the box is positive, out of it negative. */
  amountMinor: string;
  counterAccountId: string;
  description: string | null;
  entryId: string;
}

/** Posted by the product on its own — a count difference paid "from petty cash" would hide it. */
const SYSTEM_EXPENSES: ReadonlySet<string> = new Set(['cash_over_short', 'cost_of_sales', 'sales_discounts', 'bad_debts', 'inventory_shrinkage', 'depreciation_expense', 'impairment_loss', 'disposal_loss', 'fx_differences', 'inventory_method_effect']);

const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * US-049 / FR-099: a petty-cash float, the small expenses paid from it, and the top-ups that restore
 * it — each one an entry in the business's books. A count of the box is the cash count (US-015): any
 * difference is shown and posted only with a reason.
 */
@Injectable()
export class PettyCashService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
    private readonly accountsService: AccountsService,
  ) {}

  async list(userId: string, spaceId: string): Promise<FundView[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const funds = await this.db.select().from(pettyCashFunds).where(eq(pettyCashFunds.spaceId, spaceId)).orderBy(pettyCashFunds.createdAt);
    return this.views(funds);
  }

  async fund(userId: string, spaceId: string, fundId: string): Promise<{ fund: FundView; movements: PettyCashMovementView[] }> {
    await this.business(userId, spaceId, 'ledger.read');
    const fund = await this.find(spaceId, fundId);
    const rows = await this.db
      .select()
      .from(pettyCashMovements)
      .where(eq(pettyCashMovements.fundId, fund.id))
      .orderBy(desc(pettyCashMovements.movedOn), desc(pettyCashMovements.createdAt))
      .limit(100);
    return {
      fund: (await this.views([fund]))[0]!,
      movements: rows.map((m) => ({
        id: m.id,
        kind: m.kind,
        movedOn: m.movedOn,
        amountMinor: (m.kind === 'disbursement' ? -m.amountMinor : m.amountMinor).toString(),
        counterAccountId: m.counterAccountId,
        description: m.description,
        entryId: m.entryId,
      })),
    };
  }

  /** The fund's own cash account, and the float paid into it — a transfer, so nothing is spent yet. */
  async create(actor: User, spaceId: string, idempotencyKey: string, input: FundInput): Promise<FundView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const requestHash = hash(['petty-cash-fund', input]);
    const [replay] = await this.db.select().from(pettyCashFunds).where(and(eq(pettyCashFunds.spaceId, spaceId), eq(pettyCashFunds.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) {
        throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different fund.');
      }
      return (await this.views([replay]))[0]!;
    }
    const today = this.today(space.timezone);
    const on = input.establishedOn ?? today;
    if (on > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A fund is set up today or before.');
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const source = await this.source(actor.id, spaceId, chart, input.fromAccountId);
    const group = chart.find((a) => a.templateKey === 'group_asset');
    if (!group) throw new Error(`space ${spaceId} chart is missing its asset group`);
    const amount = BigInt(input.floatMinor);

    try {
      const fund = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [account] = await tx
          .insert(accounts)
          .values({
            spaceId,
            parentId: group.id,
            code: await this.accountsService.nextCode(tx, spaceId, '1'),
            type: 'asset',
            name: input.name,
            moneyKind: 'cash',
            visibility: initialVisibility(space.kind, 'cash'),
            ownerUserId: actor.id,
            creationKey: `${idempotencyKey}:petty-cash`,
            currency: space.functionalCurrency,
            createdAt: now,
          })
          .returning();
        const [fund] = await tx
          .insert(pettyCashFunds)
          .values({ spaceId, accountId: account!.id, floatMinor: amount, actorUserId: actor.id, idempotencyKey, requestHash, createdAt: now })
          .returning();
        await this.move(tx, actor, space.functionalCurrency, fund!, {
          kind: 'float',
          on,
          amount,
          counter: source,
          description: `Fondo de caja chica: ${input.name}`,
          idempotencyKey,
          requestHash,
        });
        return fund!;
      });
      return (await this.views([fund]))[0]!;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db.select().from(pettyCashFunds).where(and(eq(pettyCashFunds.spaceId, spaceId), eq(pettyCashFunds.idempotencyKey, idempotencyKey)));
        if (winner) return this.create(actor, spaceId, idempotencyKey, input);
      }
      throw dbRefusal(err) ?? err;
    }
  }

  /** A small expense paid from the box: Dr the expense · Cr petty cash. The box cannot pay out more than it holds. */
  async disburse(actor: User, spaceId: string, fundId: string, idempotencyKey: string, input: DisbursementInput): Promise<FundView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const requestHash = hash(['petty-cash-disbursement', fundId, input]);
    const replayed = await this.replay(spaceId, idempotencyKey, requestHash);
    if (replayed) return replayed;
    const fund = await this.find(spaceId, fundId);
    const today = this.today(space.timezone);
    const on = input.paidOn ?? today;
    if (on > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A payment is made today or before.');
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const expense = chart.find((a) => a.id === input.expenseAccountId);
    if (!expense) return this.privacy.accountNotFound(actor.id, spaceId, input.expenseAccountId, 'post', HttpStatus.BAD_REQUEST);
    if (expense.type !== 'expense' || expense.isGroup || expense.archivedAt || SYSTEM_EXPENSES.has(expense.templateKey ?? '')) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_expense', 'Petty cash pays for an expense category.');
    }
    const amount = BigInt(input.amountMinor);

    return this.run(spaceId, idempotencyKey, requestHash, () =>
      this.db.transaction(async (tx) => {
        const balance = await this.lockedBalance(tx, fund.accountId);
        if (amount > balance) {
          throw new AppError(HttpStatus.CONFLICT, 'petty_cash_short', 'There is not that much in petty cash; top it up first.', {
            balanceMinor: balance.toString(),
          });
        }
        await this.move(tx, actor, space.functionalCurrency, fund, {
          kind: 'disbursement',
          on,
          amount,
          counter: expense,
          description: input.description,
          idempotencyKey,
          requestHash,
        });
        return fund;
      }),
    );
  }

  /** Money back into the box — by default exactly what brings it back to its float. A transfer. */
  async topUp(actor: User, spaceId: string, fundId: string, idempotencyKey: string, input: TopUpInput): Promise<FundView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const requestHash = hash(['petty-cash-top-up', fundId, input]);
    const replayed = await this.replay(spaceId, idempotencyKey, requestHash);
    if (replayed) return replayed;
    const fund = await this.find(spaceId, fundId);
    const today = this.today(space.timezone);
    const on = input.toppedUpOn ?? today;
    if (on > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A top-up is made today or before.');
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const source = await this.source(actor.id, spaceId, chart, input.fromAccountId);
    if (source.id === fund.accountId) throw new AppError(HttpStatus.BAD_REQUEST, 'transfer_same_account', 'Money has to come from another account.');

    return this.run(spaceId, idempotencyKey, requestHash, () =>
      this.db.transaction(async (tx) => {
        const balance = await this.lockedBalance(tx, fund.accountId);
        const amount = input.amountMinor !== undefined ? BigInt(input.amountMinor) : fund.floatMinor - balance;
        if (amount <= 0n) throw new AppError(HttpStatus.CONFLICT, 'petty_cash_full', 'Petty cash is already at its float.');
        const [name] = await tx.select({ name: accounts.name }).from(accounts).where(eq(accounts.id, fund.accountId));
        await this.move(tx, actor, space.functionalCurrency, fund, {
          kind: 'top_up',
          on,
          amount,
          counter: source,
          description: `Reposición de caja chica: ${name?.name ?? ''}`,
          idempotencyKey,
          requestHash,
        });
        return fund;
      }),
    );
  }

  private async move(
    tx: Tx,
    actor: User,
    currency: string,
    fund: PettyCashFund,
    m: { kind: PettyCashMovementKind; on: string; amount: bigint; counter: Account; description: string; idempotencyKey: string; requestHash: string },
  ): Promise<void> {
    const out = m.kind === 'disbursement';
    const [entry] = await tx
      .insert(journalEntries)
      .values({
        spaceId: fund.spaceId,
        entryDate: m.on,
        description: out ? `Caja chica: ${m.description}` : m.description,
        currency,
        source: 'manual',
        idempotencyKey: `${m.idempotencyKey}:petty-cash-${m.kind}`,
        requestHash: m.requestHash,
        actorUserId: actor.id,
        // The float and a top-up only move money between two money accounts.
        isTransfer: !out,
        createdAt: this.clock.now(),
      })
      .returning({ id: journalEntries.id });
    await tx.insert(journalLines).values([
      { entryId: entry!.id, lineNo: 1, accountId: out ? m.counter.id : fund.accountId, direction: 'debit', amountMinor: m.amount },
      { entryId: entry!.id, lineNo: 2, accountId: out ? fund.accountId : m.counter.id, direction: 'credit', amountMinor: m.amount },
    ]);
    await tx.insert(pettyCashMovements).values({
      spaceId: fund.spaceId,
      fundId: fund.id,
      kind: m.kind,
      movedOn: m.on,
      amountMinor: m.amount,
      counterAccountId: m.counter.id,
      description: out ? m.description : null,
      idempotencyKey: m.idempotencyKey,
      requestHash: m.requestHash,
      entryId: entry!.id,
      actorUserId: actor.id,
      createdAt: this.clock.now(),
    });
  }

  private async run(spaceId: string, key: string, requestHash: string, work: () => Promise<PettyCashFund>): Promise<FundView> {
    try {
      return (await this.views([await work()]))[0]!;
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) {
        const replayed = await this.replay(spaceId, key, requestHash);
        if (replayed) return replayed;
      }
      throw dbRefusal(err) ?? err;
    }
  }

  private async replay(spaceId: string, key: string, requestHash: string): Promise<FundView | null> {
    const [row] = await this.db
      .select()
      .from(pettyCashMovements)
      .where(and(eq(pettyCashMovements.spaceId, spaceId), eq(pettyCashMovements.idempotencyKey, key)));
    if (!row) return null;
    if (row.requestHash !== requestHash) {
      throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for something else.');
    }
    return (await this.views([await this.find(spaceId, row.fundId)]))[0]!;
  }

  /** Locks the box's account, so two payments can never both spend its last peso. */
  private async lockedBalance(tx: Tx, accountId: string): Promise<bigint> {
    await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).for('update');
    const [row] = await tx
      .select({ net: sql<string>`coalesce(sum(case when ${journalLines.direction} = 'debit' then ${journalLines.amountMinor} else -${journalLines.amountMinor} end), 0)::text` })
      .from(journalLines)
      .where(eq(journalLines.accountId, accountId));
    return BigInt(row!.net);
  }

  private async source(userId: string, spaceId: string, chart: Account[], id: string): Promise<Account> {
    const source = chart.find((a) => a.id === id);
    if (!source) return this.privacy.accountNotFound(userId, spaceId, id, 'post', HttpStatus.BAD_REQUEST);
    if ((source.moneyKind !== 'cash' && source.moneyKind !== 'bank') || source.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'Petty cash is paid in from cash or a bank account.');
    }
    return source;
  }

  private async views(funds: PettyCashFund[]): Promise<FundView[]> {
    if (funds.length === 0) return [];
    const ids = funds.map((f) => f.accountId);
    const named = await this.db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(inArray(accounts.id, ids));
    const balances = await this.db
      .select({
        accountId: journalLines.accountId,
        net: sql<string>`sum(case when ${journalLines.direction} = 'debit' then ${journalLines.amountMinor} else -${journalLines.amountMinor} end)::text`,
      })
      .from(journalLines)
      .where(inArray(journalLines.accountId, ids))
      .groupBy(journalLines.accountId);
    const movements = await this.db
      .select()
      .from(pettyCashMovements)
      .where(inArray(pettyCashMovements.fundId, funds.map((f) => f.id)))
      .orderBy(pettyCashMovements.movedOn, pettyCashMovements.createdAt);
    const counts = await this.db
      .selectDistinctOn([cashCounts.accountId])
      .from(cashCounts)
      .where(inArray(cashCounts.accountId, ids))
      .orderBy(cashCounts.accountId, desc(cashCounts.createdAt));
    return funds.map((f) => {
      const balance = BigInt(balances.find((b) => b.accountId === f.accountId)?.net ?? '0');
      let spent = 0n;
      for (const m of movements.filter((x) => x.fundId === f.id)) spent = m.kind === 'disbursement' ? spent + m.amountMinor : 0n;
      const count = counts.find((c) => c.accountId === f.accountId);
      const toRestore = f.floatMinor - balance;
      return {
        id: f.id,
        name: named.find((a) => a.id === f.accountId)?.name ?? '',
        accountId: f.accountId,
        floatMinor: f.floatMinor.toString(),
        balanceMinor: balance.toString(),
        spentSinceTopUpMinor: spent.toString(),
        toRestoreMinor: (toRestore > 0n ? toRestore : 0n).toString(),
        lastCount: count
          ? {
              date: count.countDate,
              expectedMinor: count.expectedMinor.toString(),
              countedMinor: count.countedMinor.toString(),
              varianceMinor: count.varianceMinor.toString(),
              reason: count.reason,
            }
          : null,
      };
    });
  }

  private async find(spaceId: string, id: string): Promise<PettyCashFund> {
    const [row] = await this.db.select().from(pettyCashFunds).where(and(eq(pettyCashFunds.id, id), eq(pettyCashFunds.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'fund_not_found', 'No petty-cash fund with this id in the business.');
    return row;
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Petty cash belongs to a business.');
    return space;
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}
