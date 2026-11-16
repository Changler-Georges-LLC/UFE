import { and, eq, gte, inArray, isNotNull, lte } from 'drizzle-orm';
import type { Database } from '../db/database';
import { expectedIncome, IncomeCadence, incomeRules, ObligationCadence } from '../db/schema';

export interface Schedule {
  cadence: IncomeCadence | ObligationCadence;
  dayOfMonth: number | null;
  startsOn: string;
  endsOn: string | null;
}

const DAY = 86_400_000;
const toDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const toIso = (d: Date) => d.toISOString().slice(0, 10);

/** `YYYY-MM-DD` plus `days`. */
export function addDays(iso: string, days: number): string {
  return toIso(new Date(toDate(iso).getTime() + days * DAY));
}

function lastDayOf(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * FR-041: the dates a rule produces between `from` and `to`, both inclusive, oldest first.
 * - `monthly`: the rule's day each month; a short month uses its last day (the 31st becomes the 30th).
 * - `twice_monthly`: the quincena, the 15th and the last day of each month.
 * - `biweekly`: every 14 days from the start.
 * - `once`: the start date alone (a one-off bill).
 * - `yearly`: the start's day each year; 29 February falls on the 28th in other years.
 */
export function instanceDates(rule: Schedule, from: string, to: string): string[] {
  const lo = rule.startsOn > from ? rule.startsOn : from;
  const hi = rule.endsOn && rule.endsOn < to ? rule.endsOn : to;
  if (lo > hi) return [];
  const out: string[] = [];

  if (rule.cadence === 'once') return rule.startsOn >= lo && rule.startsOn <= hi ? [rule.startsOn] : [];

  if (rule.cadence === 'yearly') {
    const [, sm, sd] = rule.startsOn.split('-').map(Number) as [number, number, number];
    for (let year = Number(lo.slice(0, 4)); year <= Number(hi.slice(0, 4)); year++) {
      const iso = `${year}-${String(sm).padStart(2, '0')}-${String(Math.min(sd, lastDayOf(year, sm))).padStart(2, '0')}`;
      if (iso >= lo && iso <= hi) out.push(iso);
    }
    return out;
  }

  if (rule.cadence === 'biweekly') {
    const start = toDate(rule.startsOn).getTime();
    const skip = Math.max(0, Math.ceil((toDate(lo).getTime() - start) / (14 * DAY)));
    for (let t = start + skip * 14 * DAY; toIso(new Date(t)) <= hi; t += 14 * DAY) out.push(toIso(new Date(t)));
    return out;
  }

  let year = Number(lo.slice(0, 4));
  let month = Number(lo.slice(5, 7));
  while (`${year}-${String(month).padStart(2, '0')}` <= hi.slice(0, 7)) {
    const last = lastDayOf(year, month);
    const days = rule.cadence === 'monthly' ? [Math.min(rule.dayOfMonth!, last)] : [15, last];
    for (const d of days) {
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      if (iso >= lo && iso <= hi) out.push(iso);
    }
    month++;
    if (month > 12) {
      month = 1;
      year++;
    }
  }
  return out;
}

/**
 * FR-040: what a space expects between two dates, not yet settled — open one-offs plus the rule
 * instances nobody has marked received or skipped. Used to state the amount that available money
 * leaves out; it is never added to anything spendable.
 */
export async function expectedBetween(db: Database, spaceId: string, from: string, to: string): Promise<bigint> {
  const [oneOffs, rules] = await Promise.all([
    db
      .select({ amount: expectedIncome.amountMinor })
      .from(expectedIncome)
      .where(
        and(
          eq(expectedIncome.spaceId, spaceId),
          eq(expectedIncome.state, 'expected'),
          gte(expectedIncome.dueOn, from),
          lte(expectedIncome.dueOn, to),
        ),
      ),
    db.select().from(incomeRules).where(eq(incomeRules.spaceId, spaceId)),
  ]);
  let total = oneOffs.reduce((s, r) => s + r.amount, 0n);
  if (rules.length === 0) return total;
  const settled = await db
    .select({ ruleId: expectedIncome.ruleId, dueOn: expectedIncome.dueOn })
    .from(expectedIncome)
    .where(
      and(
        isNotNull(expectedIncome.ruleId),
        inArray(
          expectedIncome.ruleId,
          rules.map((r) => r.id),
        ),
        gte(expectedIncome.dueOn, from),
        lte(expectedIncome.dueOn, to),
      ),
    );
  const done = new Set(settled.map((s) => `${s.ruleId}:${s.dueOn}`));
  for (const rule of rules) {
    for (const due of instanceDates(rule, from, to)) {
      if (!done.has(`${rule.id}:${due}`)) total += rule.amountMinor;
    }
  }
  return total;
}
