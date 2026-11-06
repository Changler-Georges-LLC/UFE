import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, IncomeRecord, incomeRecords, journalEntries, journalLines, payslips, User } from '../db/schema';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { RequestDb } from '../db/request-db';

export interface IncomeInput {
  source: string;
  receivedOn: string;
  amountMinor: string;
  depositAccountId: string;
  /** Defaults to "Trabajo independiente". */
  categoryAccountId?: string;
  /** FR-048: a one-off inflow — a bonus, a sale of something you owned, a gift. */
  nonRecurring?: boolean;
  note?: string;
}

export interface IncomeRecordView {
  id: string;
  source: string;
  receivedOn: string;
  reliability: 'received' | 'non_recurring';
  categoryAccountId: string;
  depositAccountId: string;
  amountMinor: string;
  note: string | null;
  entryId: string;
  reversalEntryId: string | null;
  createdAt: string;
}

export interface IncomeMonth {
  /** `YYYY-MM`, in the space's own calendar. */
  month: string;
  recurringMinor: string;
  nonRecurringMinor: string;
  /** True for the month in progress: it is not over, so it never sets what is typical. */
  inProgress: boolean;
}

export interface IncomeSource {
  source: string;
  totalMinor: string;
  nonRecurringMinor: string;
  count: number;
  lastReceivedOn: string;
}

export interface IncomeMonths {
  months: IncomeMonth[];
  sources: IncomeSource[];
  /** Whether one-off income is counted in `typical` and `thisMonth` (FR-048: not by default). */
  includesNonRecurring: boolean;
  /**
   * What a month usually brings: the median of the finished months since income first appeared in
   * the window. The median, not the average, so one big month does not pull "usual" up. Null until
   * three finished months exist — too little history is said, not guessed.
   */
  typical: {
    medianMinor: string | null;
    averageMinor: string | null;
    monthsConsidered: number;
    reason: 'not_enough_history' | null;
  };
  thisMonth: { minor: string; vsTypicalMinor: string | null };
}

const MIN_MONTHS_FOR_TYPICAL = 3;

/** The transaction handle a caller gets, so it can write alongside the income in one commit. */
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

function incomeHash(input: IncomeInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'income',
        input.source,
        input.receivedOn,
        input.amountMinor,
        input.depositAccountId,
        input.categoryAccountId ?? null,
        input.nonRecurring ?? false,
        input.note ?? null,
      ]),
    )
    .digest('hex');
}

/** `YYYY-MM` plus `delta` months. */
function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function lastDay(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

/** Median of whole minor units; with an even count, the lower half of the two middles' sum. */
export function median(values: bigint[]): bigint | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2n;
}

/**
 * US-018 / FR-037, FR-048. Income from several sources, each recorded where it came from, and a
 * month-by-month view that sets this month against a typical one — with one-off inflows left out,
 * so a good month is not mistaken for a trend.
 */
@Injectable()
export class IncomeService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly requestDb: RequestDb,
  ) {}

  /**
   * `alongside` runs inside the same transaction once the record exists — US-019 uses it to mark an
   * expected amount received in the same commit that posts it. It does not run on a replay.
   */
  async record(
    actor: User,
    spaceId: string,
    idempotencyKey: string,
    input: IncomeInput,
    alongside?: (tx: Tx, incomeRecordId: string) => Promise<void>,
  ): Promise<IncomeRecordView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const hash = incomeHash(input);
    const [replay] = await this.db
      .select()
      .from(incomeRecords)
      .where(and(eq(incomeRecords.spaceId, spaceId), eq(incomeRecords.idempotencyKey, idempotencyKey)));
    if (replay) return this.replayOrConflict(replay, hash);

    if (space.kind !== 'personal') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'income_personal_only', 'This income is recorded in your personal space.');
    }
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const byId = new Map(chart.map((a) => [a.id, a]));
    const deposit = byId.get(input.depositAccountId);
    if (!deposit) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
    if (!deposit.moneyKind || deposit.moneyKind === 'credit_card') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'Income arrives in one of your money accounts.');
    }
    const category = input.categoryAccountId
      ? byId.get(input.categoryAccountId)
      : chart.find((a) => a.templateKey === 'freelance_income');
    if (!category) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.');
    if (category.type !== 'income') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_income', 'Income is credited to an income account.');
    }
    for (const a of [deposit, category]) {
      if (a.isGroup || a.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This account cannot receive entries.', {
          accountId: a.id,
        });
      }
    }
    const amount = BigInt(input.amountMinor);

    try {
      const id = await this.db.transaction(async (tx) => {
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.receivedOn,
            description: `Ingreso · ${input.source}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:income`,
            requestHash: hash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: deposit.id, direction: 'debit', amountMinor: amount },
          { entryId: entry!.id, lineNo: 2, accountId: category.id, direction: 'credit', amountMinor: amount },
        ]);
        const [row] = await tx
          .insert(incomeRecords)
          .values({
            spaceId,
            source: input.source,
            receivedOn: input.receivedOn,
            reliability: input.nonRecurring ? 'non_recurring' : 'received',
            categoryAccountId: category.id,
            depositAccountId: deposit.id,
            amountMinor: amount,
            note: input.note ?? null,
            entryId: entry!.id,
            actorUserId: actor.id,
            idempotencyKey,
            requestHash: hash,
            createdAt: this.clock.now(),
          })
          .returning({ id: incomeRecords.id });
        if (alongside) await alongside(tx, row!.id);
        return row!.id;
      });
      return (await this.views([id]))[0]!;
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db
          .select()
          .from(incomeRecords)
          .where(and(eq(incomeRecords.spaceId, spaceId), eq(incomeRecords.idempotencyKey, idempotencyKey)));
        if (winner) return this.replayOrConflict(winner, hash);
      }
      throw dbRefusal(err) ?? err;
    }
  }

  async list(userId: string, spaceId: string, limit: number): Promise<IncomeRecordView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db
      .select({ id: incomeRecords.id })
      .from(incomeRecords)
      .where(eq(incomeRecords.spaceId, spaceId))
      .orderBy(desc(incomeRecords.receivedOn), desc(incomeRecords.createdAt))
      .limit(limit);
    return this.views(rows.map((r) => r.id));
  }

  /** Payslips count here too, as recurring income at their gross; reversed records count nowhere. */
  async months(userId: string, spaceId: string, count: number, includeNonRecurring: boolean): Promise<IncomeMonths> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return this.requestDb.forSpace(space.kind, async () => {
      const current = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now()).slice(0, 7);
      const first = addMonths(current, -(count - 1));
      const from = `${first}-01`;
      const to = lastDay(current);

      const [records, slips] = await Promise.all([
        this.db
          .select()
          .from(incomeRecords)
          .where(and(eq(incomeRecords.spaceId, spaceId), gte(incomeRecords.receivedOn, from), lte(incomeRecords.receivedOn, to))),
        this.db
          .select()
          .from(payslips)
          .where(and(eq(payslips.spaceId, spaceId), gte(payslips.payDate, from), lte(payslips.payDate, to))),
      ]);
      const entryIds = [...records.map((r) => r.entryId), ...slips.map((p) => p.entryId)];
      const reversed = new Set(
        entryIds.length
          ? (
              await this.db
                .select({ reverses: journalEntries.reversesEntryId })
                .from(journalEntries)
                .where(inArray(journalEntries.reversesEntryId, entryIds))
            ).map((r) => r.reverses!)
          : [],
      );
      const inflows = [
        ...records
          .filter((r) => !reversed.has(r.entryId))
          .map((r) => ({ source: r.source, date: r.receivedOn, amount: r.amountMinor, oneOff: r.reliability === 'non_recurring' })),
        ...slips
          .filter((p) => !reversed.has(p.entryId))
          .map((p) => ({ source: p.employer, date: p.payDate, amount: p.grossMinor, oneOff: false })),
      ];

      const monthKeys = Array.from({ length: count }, (_, i) => addMonths(first, i));
      const byMonth = new Map(monthKeys.map((k) => [k, { recurring: 0n, oneOff: 0n }]));
      // Sources group however the name was typed: "Cliente A" and "cliente a " are one source, shown
      // with the spelling used most often (the latest one breaks a tie).
      const bySource = new Map<
        string,
        { source: string; total: bigint; oneOff: bigint; count: number; last: string; spellings: Map<string, { n: number; last: string }> }
      >();
      for (const f of inflows) {
        const m = byMonth.get(f.date.slice(0, 7))!;
        if (f.oneOff) m.oneOff += f.amount;
        else m.recurring += f.amount;
        const key = f.source.trim().toLocaleLowerCase('es');
        const s = bySource.get(key) ?? { source: '', total: 0n, oneOff: 0n, count: 0, last: '', spellings: new Map() };
        s.total += f.amount;
        if (f.oneOff) s.oneOff += f.amount;
        s.count++;
        if (f.date > s.last) s.last = f.date;
        const spelling = s.spellings.get(f.source.trim()) ?? { n: 0, last: '' };
        spelling.n++;
        if (f.date > spelling.last) spelling.last = f.date;
        s.spellings.set(f.source.trim(), spelling);
        bySource.set(key, s);
      }
      for (const s of bySource.values()) {
        s.source = [...s.spellings.entries()].sort((a, b) => b[1].n - a[1].n || b[1].last.localeCompare(a[1].last))[0]![0];
      }

      const counted = (k: string) => {
        const m = byMonth.get(k)!;
        return includeNonRecurring ? m.recurring + m.oneOff : m.recurring;
      };
      // History starts at the first month with any income: months before you used UFE are not zeros.
      const firstWithIncome = monthKeys.find((k) => {
        const m = byMonth.get(k)!;
        return m.recurring + m.oneOff > 0n;
      });
      const finished = firstWithIncome ? monthKeys.filter((k) => k >= firstWithIncome && k < current) : [];
      const enough = finished.length >= MIN_MONTHS_FOR_TYPICAL;
      const values = finished.map(counted);
      const typicalMedian = enough ? median(values) : null;
      const average = enough ? values.reduce((s, v) => s + v, 0n) / BigInt(values.length) : null;
      const now = counted(current);

      return {
        months: monthKeys.map((k) => ({
          month: k,
          recurringMinor: byMonth.get(k)!.recurring.toString(),
          nonRecurringMinor: byMonth.get(k)!.oneOff.toString(),
          inProgress: k === current,
        })),
        sources: [...bySource.values()]
          .sort((a, b) => (b.total > a.total ? 1 : b.total < a.total ? -1 : a.source.localeCompare(b.source)))
          .map((s) => ({
            source: s.source,
            totalMinor: s.total.toString(),
            nonRecurringMinor: s.oneOff.toString(),
            count: s.count,
            lastReceivedOn: s.last,
          })),
        includesNonRecurring: includeNonRecurring,
        typical: {
          medianMinor: typicalMedian?.toString() ?? null,
          averageMinor: average?.toString() ?? null,
          monthsConsidered: finished.length,
          reason: enough ? null : 'not_enough_history',
        },
        thisMonth: {
          minor: now.toString(),
          vsTypicalMinor: typicalMedian === null ? null : (now - typicalMedian).toString(),
        },
      };
    });
  }

  private async replayOrConflict(existing: IncomeRecord, hash: string): Promise<IncomeRecordView> {
    if (existing.requestHash !== hash) {
      throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for different income.');
    }
    return (await this.views([existing.id]))[0]!;
  }

  /** Keeps the order of `ids`. */
  private async views(ids: string[]): Promise<IncomeRecordView[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.select().from(incomeRecords).where(inArray(incomeRecords.id, ids));
    const reversals = await this.db
      .select({ id: journalEntries.id, reverses: journalEntries.reversesEntryId })
      .from(journalEntries)
      .where(inArray(journalEntries.reversesEntryId, rows.map((r) => r.entryId)));
    const reversedBy = new Map(reversals.map((r) => [r.reverses!, r.id]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => {
      const r = byId.get(id)!;
      return {
        id: r.id,
        source: r.source,
        receivedOn: r.receivedOn,
        reliability: r.reliability as IncomeRecordView['reliability'],
        categoryAccountId: r.categoryAccountId,
        depositAccountId: r.depositAccountId,
        amountMinor: r.amountMinor.toString(),
        note: r.note,
        entryId: r.entryId,
        reversalEntryId: reversedBy.get(r.entryId) ?? null,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }
}
