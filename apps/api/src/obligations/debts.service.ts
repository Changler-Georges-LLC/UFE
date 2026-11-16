import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, Debt, DebtRepayment, debtRepayments, debts, journalEntries, journalLines, obligations, User } from '../db/schema';
import { addDays } from '../income/schedule';
import { AccountsService } from '../ledger/accounts.service';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { DueInstance, instancesBetween, isOpen } from './instances';
import { PlanDebt, simulate, STRATEGIES, StrategyResult } from './payoff';
import { initialVisibility } from '../ledger/chart';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface DebtInput {
  lender: string;
  /** What was borrowed. */
  principalMinor: string;
  /** What is still owed today, for a loan taken before using UFE; defaults to the principal. */
  balanceMinor?: string;
  annualRateBps: number;
  feesMinor?: string;
  termMonths?: number;
  minimumPaymentMinor?: string;
  paymentDay?: number;
  startsOn: string;
  /** The money account the loan was paid into; without it, the balance is an opening balance. */
  receivedIntoAccountId?: string;
  note?: string;
}

export interface RepaymentInput {
  paymentAccountId: string;
  totalMinor: string;
  /** Any part left out is worked out: interest from the balance and rate, principal as the rest. */
  principalMinor?: string;
  interestMinor?: string;
  feeMinor?: string;
  paidOn?: string;
}

export interface RepaymentView {
  id: string;
  debtId: string;
  paidOn: string;
  paymentAccountId: string;
  totalMinor: string;
  principalMinor: string;
  interestMinor: string;
  feeMinor: string;
  entryId: string;
  reversalEntryId: string | null;
  createdAt: string;
}

export interface DebtView {
  id: string;
  lender: string;
  liabilityAccountId: string;
  principalMinor: string;
  annualRateBps: number;
  feesMinor: string;
  termMonths: number | null;
  minimumPaymentMinor: string | null;
  paymentDay: number | null;
  startsOn: string;
  note: string | null;
  /** What is owed now: the liability account's balance in the ledger. */
  outstandingMinor: string;
  /** Totals of live repayments: is the debt going down, or only the interest being paid? */
  paid: { principalMinor: string; interestMinor: string; feeMinor: string; count: number };
  /** The next payment's split at the stated rate, if the minimum were paid. */
  nextSplit: { interestMinor: string; principalMinor: string } | null;
  obligationId: string | null;
  nextInstalment: DueInstance | null;
  repayments: RepaymentView[];
  createdAt: string;
}

/**
 * FR-054 / FR-055: three ways to pay the same debts, each with what it costs and when it ends —
 * labelled a projection and with its assumptions stated, never a promise.
 */
export interface PayoffPlan {
  projection: true;
  startMonth: string;
  monthlyBudgetMinor: string;
  /** The least the budget can be: every debt's monthly payment. */
  minimumsMinor: string;
  debts: { id: string; lender: string; balanceMinor: string; annualRateBps: number; minimumMinor: string }[];
  strategies: StrategyResult[];
  /** The strategy that pays off everything with the least interest; null if none does. */
  cheapest: StrategyResult['strategy'] | null;
  /** What the figures rest on; each is shown with the plan. */
  assumptions: string[];
}

/** A month's interest on a balance: balance × rate ÷ 12, rounded half up to the cent. */
export function monthlyInterest(balanceMinor: bigint, annualRateBps: number): bigint {
  if (balanceMinor <= 0n || annualRateBps <= 0) return 0n;
  return (balanceMinor * BigInt(annualRateBps) + 60_000n) / 120_000n;
}

/** `YYYY-MM-DD` plus `months` whole months, the day kept or pulled back to the month's end. */
function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

function repaymentHash(debtId: string, input: RepaymentInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'repayment',
        debtId,
        input.paymentAccountId,
        input.totalMinor,
        input.principalMinor ?? null,
        input.interestMinor ?? null,
        input.feeMinor ?? null,
        input.paidOn ?? null,
      ]),
    )
    .digest('hex');
}

/**
 * US-024 / FR-052, FR-053. A debt with its terms and its own liability account; every repayment is
 * split into principal and interest as separate lines (AC-05.2: of RD$12,000 with RD$4,000 principal,
 * the debt falls by RD$4,000 and interest expense rises by RD$8,000). A minimum payment becomes an
 * instalment plan, so its dates count as committed outflows.
 */
@Injectable()
export class DebtsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly accountsService: AccountsService,
  ) {}

  async create(actor: User, spaceId: string, idempotencyKey: string, input: DebtInput): Promise<DebtView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const today = this.today(space);
    const [replay] = await this.db
      .select()
      .from(debts)
      .where(and(eq(debts.spaceId, spaceId), eq(debts.idempotencyKey, idempotencyKey)));
    if (replay) return this.view(replay, today);

    const principal = BigInt(input.principalMinor);
    const balance = BigInt(input.balanceMinor ?? input.principalMinor);
    const fees = BigInt(input.feesMinor ?? '0');
    if (balance > principal + fees) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'balance_exceeds_principal', 'What is owed cannot be more than was borrowed and charged.');
    }
    if ((input.minimumPaymentMinor === undefined) !== (input.paymentDay === undefined)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'payment_day_mismatch', 'A minimum payment needs its day of the month, and a day needs its payment.');
    }
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const group = chart.find((a) => a.templateKey === 'group_liability');
    const interest = chart.find((a) => a.templateKey === 'interest_expense');
    const equity = chart.find((a) => a.templateKey === 'opening_balance') ?? chart.find((a) => a.templateKey === 'owner_capital');
    if (!group || !interest || !equity) throw new Error(`space ${spaceId} chart is missing what a debt needs`);
    let receivedInto = null;
    if (input.receivedIntoAccountId) {
      receivedInto = chart.find((a) => a.id === input.receivedIntoAccountId);
      if (!receivedInto) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
      if (!receivedInto.moneyKind || receivedInto.moneyKind === 'credit_card' || receivedInto.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A loan is paid into one of your money accounts.');
      }
      if (balance !== principal) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'balance_with_disbursement', 'A loan received today is owed in full; leave the balance out.');
      }
    }

    try {
      const id = await this.db.transaction(async (tx) => {
        const now = this.clock.now();
        const [liability] = await tx
          .insert(accounts)
          .values({
            spaceId,
            parentId: group.id,
            code: await this.accountsService.nextCode(tx, spaceId, '2'),
            type: 'liability',
            name: `Préstamo · ${input.lender}`,
            visibility: initialVisibility(space.kind, null),
            ownerUserId: actor.id,
            currency: space.functionalCurrency,
            createdAt: now,
          })
          .returning();
        // The opening entry: the debt is credited what is owed. Received today, the money account takes
        // the principal and the fees are financed — owed on top, charged to interest expense; otherwise
        // what is owed today is an opening balance.
        const owed = receivedInto ? principal + fees : balance;
        const lines = receivedInto
          ? [
              { accountId: receivedInto.id, direction: 'debit' as const, amountMinor: principal },
              ...(fees > 0n ? [{ accountId: interest.id, direction: 'debit' as const, amountMinor: fees }] : []),
            ]
          : [{ accountId: equity.id, direction: 'debit' as const, amountMinor: owed }];
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.startsOn,
            description: `Préstamo · ${input.lender}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:debt`,
            requestHash: 'debt-opening',
            actorUserId: actor.id,
            createdAt: now,
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          ...lines.map((l, i) => ({ entryId: entry!.id, lineNo: i + 1, ...l })),
          { entryId: entry!.id, lineNo: lines.length + 1, accountId: liability!.id, direction: 'credit' as const, amountMinor: owed },
        ]);
        const [debt] = await tx
          .insert(debts)
          .values({
            spaceId,
            lender: input.lender,
            liabilityAccountId: liability!.id,
            principalMinor: principal,
            annualRateBps: input.annualRateBps,
            feesMinor: fees,
            termMonths: input.termMonths ?? null,
            minimumPaymentMinor: input.minimumPaymentMinor ? BigInt(input.minimumPaymentMinor) : null,
            paymentDay: input.paymentDay ?? null,
            startsOn: input.startsOn,
            note: input.note ?? null,
            actorUserId: actor.id,
            idempotencyKey,
            createdAt: now,
          })
          .returning();
        // A minimum payment on a day is an instalment plan: its dates are committed outflows.
        if (debt!.minimumPaymentMinor && debt!.paymentDay) {
          await tx.insert(obligations).values({
            spaceId,
            kind: 'instalment_plan',
            payee: input.lender,
            amountMinor: debt!.minimumPaymentMinor,
            categoryAccountId: interest.id,
            cadence: 'monthly',
            dayOfMonth: debt!.paymentDay,
            startsOn: addDays(input.startsOn, 1),
            endsOn: input.termMonths ? addMonths(input.startsOn, input.termMonths) : null,
            debtId: debt!.id,
            actorUserId: actor.id,
            idempotencyKey: `${idempotencyKey}:instalments`,
            createdAt: now,
          });
        }
        return debt!.id;
      });
      const [row] = await this.db.select().from(debts).where(eq(debts.id, id));
      return this.view(row!, today);
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db
          .select()
          .from(debts)
          .where(and(eq(debts.spaceId, spaceId), eq(debts.idempotencyKey, idempotencyKey)));
        if (winner) return this.view(winner, today);
      }
      throw dbRefusal(err) ?? err;
    }
  }

  async list(userId: string, spaceId: string): Promise<DebtView[]> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = this.today(space);
    const rows = await this.db.select().from(debts).where(eq(debts.spaceId, spaceId)).orderBy(asc(debts.createdAt));
    return Promise.all(rows.map((d) => this.view(d, today)));
  }

  async get(userId: string, spaceId: string, debtId: string): Promise<DebtView> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return this.view(await this.debt(spaceId, debtId), this.today(space));
  }

  /**
   * FR-053: a repayment, always split. Parts given are kept; interest left out is the month's interest
   * on the balance at the stated rate; principal is what remains. Principal can never pass the balance.
   * `alongside` runs in the same commit (US-024 settles the instalment it paid).
   */
  async repay(
    actor: User,
    spaceId: string,
    idempotencyKey: string,
    debtId: string,
    input: RepaymentInput,
    alongside?: (tx: Tx, repaymentId: string) => Promise<void>,
  ): Promise<RepaymentView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const hash = repaymentHash(debtId, input);
    const [replay] = await this.db
      .select()
      .from(debtRepayments)
      .where(and(eq(debtRepayments.spaceId, spaceId), eq(debtRepayments.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== hash) {
        throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different repayment.');
      }
      return (await this.repaymentViews([replay]))[0]!;
    }
    const debt = await this.debt(spaceId, debtId);
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const payment = chart.find((a) => a.id === input.paymentAccountId);
    const interestAccount = chart.find((a) => a.templateKey === 'interest_expense')!;
    if (!payment) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
    if (!payment.moneyKind || payment.id === debt.liabilityAccountId) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A debt is paid from cash, a bank or a card.');
    }
    if (payment.archivedAt) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This account is archived.');

    try {
      const id = await this.db.transaction(async (tx) => {
        // Locking the debt's account serialises repayments, so two can never both take the last of it.
        await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, debt.liabilityAccountId)).for('update');
        const outstanding = await this.outstanding(tx, debt.liabilityAccountId);
        const total = BigInt(input.totalMinor);
        const fee = BigInt(input.feeMinor ?? '0');
        let interest: bigint;
        let principal: bigint;
        if (input.principalMinor !== undefined && input.interestMinor !== undefined) {
          principal = BigInt(input.principalMinor);
          interest = BigInt(input.interestMinor);
        } else if (input.principalMinor !== undefined) {
          principal = BigInt(input.principalMinor);
          interest = total - principal - fee;
        } else if (input.interestMinor !== undefined) {
          interest = BigInt(input.interestMinor);
          principal = total - interest - fee;
        } else {
          const suggested = monthlyInterest(outstanding, debt.annualRateBps);
          interest = suggested < total - fee ? suggested : total - fee;
          principal = total - fee - interest;
        }
        if (principal < 0n || interest < 0n || principal + interest + fee !== total) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'split_mismatch', 'Principal, interest and fees must add up to the payment.', {
            totalMinor: total.toString(),
          });
        }
        if (principal > outstanding) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'repayment_exceeds_balance', 'More principal than is owed cannot be repaid.', {
            outstandingMinor: outstanding.toString(),
          });
        }
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.paidOn ?? this.today(space),
            description: `Pago de préstamo · ${debt.lender}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:repayment`,
            requestHash: hash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        // FR-053: principal and interest are separate lines, never one blended figure.
        const debits = [
          { accountId: debt.liabilityAccountId, amountMinor: principal },
          { accountId: interestAccount.id, amountMinor: interest },
          { accountId: interestAccount.id, amountMinor: fee },
        ].filter((l) => l.amountMinor > 0n);
        await tx.insert(journalLines).values([
          ...debits.map((l, i) => ({ entryId: entry!.id, lineNo: i + 1, direction: 'debit' as const, ...l })),
          { entryId: entry!.id, lineNo: debits.length + 1, accountId: payment.id, direction: 'credit' as const, amountMinor: total },
        ]);
        const [row] = await tx
          .insert(debtRepayments)
          .values({
            spaceId,
            debtId: debt.id,
            paidOn: input.paidOn ?? this.today(space),
            paymentAccountId: payment.id,
            totalMinor: total,
            principalMinor: principal,
            interestMinor: interest,
            feeMinor: fee,
            entryId: entry!.id,
            actorUserId: actor.id,
            idempotencyKey,
            requestHash: hash,
            createdAt: this.clock.now(),
          })
          .returning({ id: debtRepayments.id });
        if (alongside) await alongside(tx, row!.id);
        return row!.id;
      });
      const [row] = await this.db.select().from(debtRepayments).where(eq(debtRepayments.id, id));
      return (await this.repaymentViews([row!]))[0]!;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db
          .select()
          .from(debtRepayments)
          .where(and(eq(debtRepayments.spaceId, spaceId), eq(debtRepayments.idempotencyKey, idempotencyKey)));
        if (winner && winner.requestHash === hash) return (await this.repaymentViews([winner]))[0]!;
      }
      throw dbRefusal(err) ?? err;
    }
  }

  /**
   * AC-05.3: the strategies compared, each with a total cost and an end date computed from stated
   * assumptions. Uses what each debt owes now and its monthly payment; the budget is the most that
   * goes to all of them each month (at least the sum of their payments).
   */
  async plan(userId: string, spaceId: string, monthlyBudgetMinor?: string): Promise<PayoffPlan> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = this.today(space);
    const rows = await this.db.select().from(debts).where(eq(debts.spaceId, spaceId)).orderBy(asc(debts.createdAt));
    const owed: PlanDebt[] = [];
    for (const d of rows) {
      const balance = await this.outstanding(this.db, d.liabilityAccountId);
      if (balance > 0n) {
        owed.push({ id: d.id, lender: d.lender, balanceMinor: balance, annualRateBps: d.annualRateBps, minimumMinor: d.minimumPaymentMinor ?? 0n });
      }
    }
    const minimums = owed.reduce((s, d) => s + d.minimumMinor, 0n);
    const budget = monthlyBudgetMinor === undefined ? minimums : BigInt(monthlyBudgetMinor);
    if (budget < minimums) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'budget_below_minimums', 'The monthly budget has to cover every debt’s payment.', {
        minimumsMinor: minimums.toString(),
      });
    }
    const startMonth = today.slice(0, 7);
    const strategies = STRATEGIES.map((st) => simulate(st, owed, budget, startMonth));
    const cheapest = strategies
      .filter((r) => r.paysOff)
      .sort((a, b) => (BigInt(a.totalInterestMinor) < BigInt(b.totalInterestMinor) ? -1 : BigInt(a.totalInterestMinor) > BigInt(b.totalInterestMinor) ? 1 : a.months - b.months))[0];
    return {
      projection: true,
      startMonth,
      monthlyBudgetMinor: budget.toString(),
      minimumsMinor: minimums.toString(),
      debts: owed.map((d) => ({
        id: d.id,
        lender: d.lender,
        balanceMinor: d.balanceMinor.toString(),
        annualRateBps: d.annualRateBps,
        minimumMinor: d.minimumMinor.toString(),
      })),
      strategies,
      cheapest: owed.length && cheapest ? cheapest.strategy : null,
      assumptions: [
        'interest_monthly_at_stated_rate',
        'payments_every_month_from_start',
        'no_new_borrowing',
        'rates_do_not_change',
        'fees_not_included',
        'minimums_as_recorded',
      ],
    };
  }

  // ---------------------------------------------------------------------------------------------

  private async debt(spaceId: string, debtId: string): Promise<Debt> {
    const [row] = await this.db
      .select()
      .from(debts)
      .where(and(eq(debts.id, debtId), eq(debts.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'debt_not_found', 'No debt with this id in the space.');
    return row;
  }

  /** What the liability account says is owed: credits less debits. */
  private async outstanding(db: Pick<Database, 'execute'>, accountId: string): Promise<bigint> {
    const result = await db.execute(sql`
      select coalesce(sum(case when direction = 'credit' then amount_minor else -amount_minor end), 0)::text as owed
        from journal_lines where account_id = ${accountId}
    `);
    return BigInt((result.rows[0] as { owed: string }).owed);
  }

  private async repaymentViews(rows: DebtRepayment[]): Promise<RepaymentView[]> {
    if (rows.length === 0) return [];
    const reversals = await this.db
      .select({ id: journalEntries.id, reverses: journalEntries.reversesEntryId })
      .from(journalEntries)
      .where(
        inArray(
          journalEntries.reversesEntryId,
          rows.map((r) => r.entryId),
        ),
      );
    const reversedBy = new Map(reversals.map((r) => [r.reverses!, r.id]));
    return rows.map((r) => ({
      id: r.id,
      debtId: r.debtId,
      paidOn: r.paidOn,
      paymentAccountId: r.paymentAccountId,
      totalMinor: r.totalMinor.toString(),
      principalMinor: r.principalMinor.toString(),
      interestMinor: r.interestMinor.toString(),
      feeMinor: r.feeMinor.toString(),
      entryId: r.entryId,
      reversalEntryId: reversedBy.get(r.entryId) ?? null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  private today(space: { timezone: string }): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
  }

  private async view(d: Debt, today: string): Promise<DebtView> {
    const rows = await this.db
      .select()
      .from(debtRepayments)
      .where(eq(debtRepayments.debtId, d.id))
      .orderBy(desc(debtRepayments.paidOn), desc(debtRepayments.createdAt));
    const repayments = await this.repaymentViews(rows);
    const live = repayments.filter((r) => !r.reversalEntryId);
    const sum = (pick: (r: RepaymentView) => string) => live.reduce((s, r) => s + BigInt(pick(r)), 0n).toString();
    const outstanding = await this.outstanding(this.db, d.liabilityAccountId);
    const [plan] = await this.db.select({ id: obligations.id }).from(obligations).where(eq(obligations.debtId, d.id));
    const next = plan ? (await instancesBetween(this.db, d.spaceId, addDays(today, -180), addDays(today, 400), today, [plan.id])).find(isOpen) : undefined;
    const nextInterest = monthlyInterest(outstanding, d.annualRateBps);
    const payment = d.minimumPaymentMinor;
    return {
      id: d.id,
      lender: d.lender,
      liabilityAccountId: d.liabilityAccountId,
      principalMinor: d.principalMinor.toString(),
      annualRateBps: d.annualRateBps,
      feesMinor: d.feesMinor.toString(),
      termMonths: d.termMonths,
      minimumPaymentMinor: payment?.toString() ?? null,
      paymentDay: d.paymentDay,
      startsOn: d.startsOn,
      note: d.note,
      outstandingMinor: outstanding.toString(),
      paid: { principalMinor: sum((r) => r.principalMinor), interestMinor: sum((r) => r.interestMinor), feeMinor: sum((r) => r.feeMinor), count: live.length },
      nextSplit:
        payment && outstanding > 0n
          ? {
              interestMinor: (nextInterest < payment ? nextInterest : payment).toString(),
              principalMinor: (payment > nextInterest ? (payment - nextInterest < outstanding ? payment - nextInterest : outstanding) : 0n).toString(),
            }
          : null,
      obligationId: plan?.id ?? null,
      nextInstalment: next ?? null,
      repayments,
      createdAt: d.createdAt.toISOString(),
    };
  }
}
