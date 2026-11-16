import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { RequestDb } from '../db/request-db';
import { spaces } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';

/**
 * How a month stands in the record. `missing` is a month after the record began with nothing in it:
 * a gap, never a month of zero (FR-116). `before_record` is before the first entry anyone made.
 */
export type MonthState = 'recorded' | 'missing' | 'before_record' | 'in_progress';

export interface YearMonth {
  month: string;
  state: MonthState;
  /** Null for a missing or not-yet-recorded month: there is no figure, so none is shown. */
  incomeMinor: string | null;
  spendingMinor: string | null;
  earnedMinor: string | null;
}

export interface Figures {
  incomeMinor: string;
  spendingMinor: string;
  earnedMinor: string;
}

/**
 * FR-114: a comparison is offered only when both sides exist in the record; otherwise it is absent,
 * with the reason. A month whose counterpart was not recorded is left out of both sides and named.
 */
export type Comparison =
  | {
      available: true;
      reason: null;
      /** The months compared, this period's and the earlier one's, pairwise. */
      months: { current: string; prior: string }[];
      excluded: { month: string; counterpart: string; reason: 'counterpart_missing' | 'counterpart_before_record' }[];
      current: Figures;
      prior: Figures;
      change: Figures;
    }
  | {
      available: false;
      reason: 'no_complete_month' | 'prior_month_missing' | 'prior_month_before_record' | 'no_prior_year' | 'no_comparable_months';
      months: [];
      excluded: { month: string; counterpart: string; reason: 'counterpart_missing' | 'counterpart_before_record' }[];
      current: null;
      prior: null;
      change: null;
    };

export interface YearReview {
  /** FR-115: every annual figure says its period. */
  period: { fiscalYearStart: string; asOf: string; fiscalYearStartMonth: number };
  /** FR-117: from the first complete month; before that, the reason. */
  available: boolean;
  unavailableReason: 'no_complete_month' | null;
  months: YearMonth[];
  /** FR-115: coverage in complete months, and what is not covered, by name. */
  coverage: {
    completeMonths: number;
    monthsInPeriod: number;
    missing: string[];
    beforeRecord: string[];
    recordStartsOn: string | null;
  };
  /** FR-115: how much the figures can be leaned on. */
  confidence: { level: 'complete' | 'partial'; reasons: ('missing_months' | 'record_started_this_year')[] };
  /** Year to date: every recorded month, the one still running included. */
  totals: { incomeMinor: string; spendingMinor: string; earnedMinor: string };
  /** Per complete recorded month — missing months are left out, not averaged in as zeros (AC-10.7). */
  monthlyAverage: { incomeMinor: string; spendingMinor: string; earnedMinor: string } | null;
  /** US-058 / FR-114: the latest complete month against the one before, and the year so far against the same months last year. */
  comparisons: { priorPeriod: Comparison; lastYear: Comparison };
}

const addMonths = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
/** Rounded half away from zero, so an average never drifts by a cent in one direction. */
const average = (total: bigint, n: number) => {
  const d = BigInt(n);
  const half = total < 0n ? -d : d;
  return ((2n * total + half) / (2n * d)).toString();
};

/**
 * US-057 / FR-113, FR-115–FR-118, AC-10.6–AC-10.8: the year so far, from the first day of the fiscal
 * year to the reporting date. Each month is recorded, missing or before the record began; totals and
 * averages use recorded months only, and the coverage says how many. No score, rank or benchmark —
 * the review describes this space's own record and nothing else.
 */
@Injectable()
export class YearReviewService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly requestDb: RequestDb,
  ) {}

  async review(userId: string, spaceId: string, asOf?: string): Promise<YearReview> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const date = asOf ?? today;
    if (date > today) throw new AppError(HttpStatus.BAD_REQUEST, 'as_of_in_future', 'A year review is of today or a day before.');
    const [row] = await this.db.select({ start: spaces.fiscalYearStartMonth }).from(spaces).where(eq(spaces.id, spaceId));
    const startMonth = row!.start;

    // The fiscal year that contains the date: it began on the 1st of its start month, this year or last.
    const year = Number(date.slice(0, 4));
    const thisMonth = Number(date.slice(5, 7));
    const fyStartMonth = `${thisMonth >= startMonth ? year : year - 1}-${String(startMonth).padStart(2, '0')}`;
    const fiscalYearStart = `${fyStartMonth}-01`;
    // The year before, so last year's months can be compared with this year's (US-058).
    const previousStart = `${addMonths(fyStartMonth, -12)}-01`;

    return this.requestDb.forSpace(space.kind, async () => {
      const rows = await this.db.execute(sql`
        select to_char(e.entry_date, 'YYYY-MM') as month,
               coalesce(sum(case when a.type = 'income' then (case when l.direction = 'credit' then l.amount_minor else -l.amount_minor end) end), 0)::text as income,
               coalesce(sum(case when a.type = 'expense' then (case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end) end), 0)::text as spending
          from journal_entries e
          join journal_lines l on l.entry_id = e.id
          join accounts a on a.id = l.account_id
         where e.space_id = ${spaceId} and e.entry_date >= ${previousStart} and e.entry_date <= ${date}
         group by 1
      `).then((r) => r.rows as { month: string; income: string; spending: string }[]);
      const [first] = await this.db.execute(sql`
        select min(e.entry_date)::text as first from journal_entries e
          join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
         where e.space_id = ${spaceId}
      `).then((r) => r.rows as { first: string | null }[]);
      const recordStartsOn = first?.first ?? null;
      const recordStartMonth = recordStartsOn?.slice(0, 7) ?? null;
      const byMonth = new Map(rows.map((r) => [r.month, r]));

      const monthOf = (m: string): YearMonth => {
        const r = byMonth.get(m);
        const complete = lastDay(m) <= date && lastDay(m) < today;
        const state: MonthState = !complete ? 'in_progress' : r ? 'recorded' : recordStartMonth && m > recordStartMonth ? 'missing' : 'before_record';
        const income = r ? BigInt(r.income) : null;
        const spending = r ? BigInt(r.spending) : null;
        return {
          month: m,
          state,
          incomeMinor: income?.toString() ?? (state === 'in_progress' ? '0' : null),
          spendingMinor: spending?.toString() ?? (state === 'in_progress' ? '0' : null),
          earnedMinor: income !== null && spending !== null ? (income - spending).toString() : state === 'in_progress' ? '0' : null,
        };
      };
      const months: YearMonth[] = [];
      for (let m = fyStartMonth; m <= date.slice(0, 7); m = addMonths(m, 1)) months.push(monthOf(m));

      const recorded = months.filter((m) => m.state === 'recorded');
      const counted = months.filter((m) => m.state === 'recorded' || m.state === 'in_progress');
      const sum = (key: 'incomeMinor' | 'spendingMinor' | 'earnedMinor', of: YearMonth[]) => of.reduce((s, m) => s + BigInt(m[key] ?? '0'), 0n);
      const missing = months.filter((m) => m.state === 'missing').map((m) => m.month);
      const beforeRecord = months.filter((m) => m.state === 'before_record').map((m) => m.month);
      const reasons: YearReview['confidence']['reasons'] = [];
      if (missing.length > 0) reasons.push('missing_months');
      if (beforeRecord.length > 0) reasons.push('record_started_this_year');

      const figures = (of: YearMonth[]): Figures => ({
        incomeMinor: sum('incomeMinor', of).toString(),
        spendingMinor: sum('spendingMinor', of).toString(),
        earnedMinor: sum('earnedMinor', of).toString(),
      });
      const compare = (pairs: { current: YearMonth; prior: YearMonth }[]): Comparison => {
        const excluded = pairs
          .filter((p) => p.prior.state !== 'recorded')
          .map((p) => ({ month: p.current.month, counterpart: p.prior.month, reason: p.prior.state === 'missing' ? ('counterpart_missing' as const) : ('counterpart_before_record' as const) }));
        const kept = pairs.filter((p) => p.prior.state === 'recorded');
        if (kept.length === 0) return { available: false, reason: 'no_comparable_months', months: [], excluded, current: null, prior: null, change: null };
        const current = figures(kept.map((p) => p.current));
        const prior = figures(kept.map((p) => p.prior));
        return {
          available: true,
          reason: null,
          months: kept.map((p) => ({ current: p.current.month, prior: p.prior.month })),
          excluded,
          current,
          prior,
          change: {
            incomeMinor: (BigInt(current.incomeMinor) - BigInt(prior.incomeMinor)).toString(),
            spendingMinor: (BigInt(current.spendingMinor) - BigInt(prior.spendingMinor)).toString(),
            earnedMinor: (BigInt(current.earnedMinor) - BigInt(prior.earnedMinor)).toString(),
          },
        };
      };
      const absent = (reason: Exclude<Comparison['reason'], null>): Comparison => ({ available: false, reason, months: [], excluded: [], current: null, prior: null, change: null });

      // The prior period: the latest complete recorded month against the month before it.
      const latest = recorded.at(-1);
      let priorPeriod: Comparison;
      if (!latest) priorPeriod = absent('no_complete_month');
      else {
        const before = monthOf(addMonths(latest.month, -1));
        priorPeriod =
          before.state === 'recorded'
            ? compare([{ current: latest, prior: before }])
            : absent(before.state === 'missing' ? 'prior_month_missing' : 'prior_month_before_record');
      }
      // The same period last year — only when last year is in the record at all (FR-114, AC-10.6).
      const lastYearMonths = recorded.map((m) => ({ current: m, prior: monthOf(addMonths(m.month, -12)) }));
      const lastYear: Comparison =
        recorded.length === 0
          ? absent('no_complete_month')
          : !recordStartMonth || recordStartMonth > addMonths(recorded.at(-1)!.month, -12)
            ? absent('no_prior_year')
            : compare(lastYearMonths);

      return {
        period: { fiscalYearStart, asOf: date, fiscalYearStartMonth: startMonth },
        available: recorded.length > 0,
        unavailableReason: recorded.length > 0 ? null : 'no_complete_month',
        months,
        coverage: {
          completeMonths: recorded.length,
          monthsInPeriod: months.filter((m) => m.state !== 'in_progress').length,
          missing,
          beforeRecord,
          recordStartsOn,
        },
        confidence: { level: reasons.length === 0 ? 'complete' : 'partial', reasons },
        totals: { incomeMinor: sum('incomeMinor', counted).toString(), spendingMinor: sum('spendingMinor', counted).toString(), earnedMinor: sum('earnedMinor', counted).toString() },
        monthlyAverage:
          recorded.length === 0
            ? null
            : {
                incomeMinor: average(sum('incomeMinor', recorded), recorded.length),
                spendingMinor: average(sum('spendingMinor', recorded), recorded.length),
                earnedMinor: average(sum('earnedMinor', recorded), recorded.length),
              },
        comparisons: { priorPeriod, lastYear },
      };
    });
  }

  /** FR-113: the month a space's fiscal year starts — owner or administrator. */
  async setFiscalYear(userId: string, spaceId: string, startMonth: number): Promise<{ fiscalYearStartMonth: number }> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.accounts');
    await this.db.update(spaces).set({ fiscalYearStartMonth: startMonth }).where(eq(spaces.id, spaceId));
    return { fiscalYearStartMonth: startMonth };
  }
}
