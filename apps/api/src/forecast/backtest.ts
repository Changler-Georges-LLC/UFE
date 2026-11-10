import { BASELINE_MONTHS } from '@ufe/shared';
import { and, eq, lt, sql } from 'drizzle-orm';
import type { Database } from '../db/database';
import { expectedIncome, incomeRules } from '../db/schema';
import { addMonths, lastDayOf } from '../fixed-assets/schedule';
import { addDays, instanceDates } from '../income/schedule';
import { instancesBetween } from '../obligations/instances';

/** Money accounts, as the forecast counts them: everything that holds money except a card that lends it. */
const MONEY = sql`a.money_kind is not null and a.money_kind <> 'credit_card'`;

/** An entry an input of its own already covers — so "usual" flows never count it twice. */
const COVERED = sql`(
  e.is_transfer
  or exists (select 1 from sale_payments p where p.entry_id = e.id)
  or exists (select 1 from bill_payments p where p.entry_id = e.id)
  or exists (select 1 from income_records r join expected_income x on x.income_record_id = r.id where r.entry_id = e.id)
  or exists (select 1 from spends s join obligation_instances i on i.spend_id = s.id where s.entry_id = e.id)
  or exists (select 1 from debt_repayments d join obligation_instances i on i.repayment_id = d.id where d.entry_id = e.id)
)`;

export interface MonthTest {
  month: string;
  /** What the money really did that month. */
  actualMinor: string;
  /** What the straight line said it would do, from the months before. */
  baselineMinor: string;
  /** What the forecast's inputs said it would do, knowing only what was known on the month's first day. */
  forecastMinor: string;
}

export interface Evaluation {
  months: MonthTest[];
  /** Mean absolute miss, over the months tested. */
  forecastErrorMinor: string | null;
  baselineErrorMinor: string | null;
  /** FR-298: shown only when it beats the baseline; otherwise withdrawn — never shown with a disclaimer. */
  verdict: 'beats_baseline' | 'withdrawn';
  reason: 'does_not_beat_baseline' | 'untested' | null;
}

/**
 * E29 / US-126 / FR-298: the forecast's track record against its baseline, on the pilot set — the last
 * full months there was history before. For each, both predict the month's change in money from what was
 * known on its first day, and both are held to what happened. A forecast that cannot beat the straight
 * line is withdrawn.
 */
export async function evaluate(db: Database, spaceId: string, today: string): Promise<Evaluation> {
  const thisMonth = today.slice(0, 7);
  const first = ((await db.execute(sql`select to_char(min(entry_date), 'YYYY-MM') as m from journal_entries where space_id = ${spaceId}`)).rows[0] as { m: string | null }).m;
  const months: MonthTest[] = [];
  if (first) {
    // The pilot set: up to three of the most recent full months that had at least one full month before them.
    const candidates = [3, 2, 1].map((k) => addMonths(thisMonth, -k)).filter((m) => m > first);
    for (const m of candidates) months.push(await predictMonth(db, spaceId, m, first));
  }
  if (months.length === 0) return { months, forecastErrorMinor: null, baselineErrorMinor: null, verdict: 'withdrawn', reason: 'untested' };
  const mae = (pick: (t: MonthTest) => string) => months.reduce((s, t) => s + abs(BigInt(pick(t)) - BigInt(t.actualMinor)), 0n) / BigInt(months.length);
  const forecastError = mae((t) => t.forecastMinor);
  const baselineError = mae((t) => t.baselineMinor);
  const beats = forecastError < baselineError;
  return {
    months,
    forecastErrorMinor: forecastError.toString(),
    baselineErrorMinor: baselineError.toString(),
    verdict: beats ? 'beats_baseline' : 'withdrawn',
    reason: beats ? null : 'does_not_beat_baseline',
  };
}

const abs = (v: bigint) => (v < 0n ? -v : v);

/** One month, predicted both ways from its first day, and what really happened. */
async function predictMonth(db: Database, spaceId: string, month: string, first: string): Promise<MonthTest> {
  const start = `${month}-01`;
  const end = lastDayOf(month);
  const prior = [3, 2, 1].map((k) => addMonths(month, -k)).filter((m) => m >= first).slice(-BASELINE_MONTHS);
  const flows = (
    await db.execute(sql`
      select to_char(e.entry_date, 'YYYY-MM') as month,
             sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end)::text as net,
             coalesce(sum(case when l.direction = 'debit' and not ${COVERED} then l.amount_minor end), 0)::text as usual_in,
             coalesce(sum(case when l.direction = 'credit' and not ${COVERED} then l.amount_minor end), 0)::text as usual_out
        from journal_lines l
        join accounts a on a.id = l.account_id
        join journal_entries e on e.id = l.entry_id
       where e.space_id = ${spaceId} and ${MONEY}
         and e.entry_date >= ${`${prior[0] ?? month}-01`}::date and e.entry_date <= ${end}::date
       group by 1
    `)
  ).rows as { month: string; net: string; usual_in: string; usual_out: string }[];
  const of = (m: string) => flows.find((f) => f.month === m);
  const mean = (k: 'net' | 'usual_in' | 'usual_out') => (prior.length ? prior.reduce((s, m) => s + BigInt(of(m)?.[k] ?? '0'), 0n) / BigInt(prior.length) : 0n);

  const actual = BigInt(of(month)?.net ?? '0');
  const baseline = mean('net');

  // Usual money in and out, as the forecast would have carried it.
  let forecast = mean('usual_in') - mean('usual_out');

  // Receivables open on the first day, collected by their due date if it falls by the month's end.
  const receivables = (
    await db.execute(sql`
      select coalesce(sum(greatest(0,
               s.total_minor
               - coalesce((select sum(p.amount_minor + p.discount_minor) from sale_payments p where p.sale_id = s.id and p.paid_on < ${start}::date), 0)
               - coalesce((select sum(w.amount_minor) from sale_write_offs w where w.sale_id = s.id and w.written_off_on < ${start}::date), 0))), 0)::text as v
        from sales s
       where s.space_id = ${spaceId} and s.kind = 'credit' and s.state <> 'cancelled'
         and s.sold_on < ${start}::date and coalesce(s.due_on, s.sold_on) <= ${end}::date
    `)
  ).rows[0] as { v: string };
  forecast += BigInt(receivables.v);

  // Supplier bills open on the first day, paid by their due date if it falls by the month's end.
  const payables = (
    await db.execute(sql`
      select coalesce(sum(greatest(0, b.total_minor - coalesce((select sum(p.amount_minor) from bill_payments p where p.bill_id = b.id and p.paid_on < ${start}::date), 0))), 0)::text as v
        from supplier_bills b
       where b.space_id = ${spaceId} and b.state <> 'cancelled' and b.billed_on < ${start}::date and b.due_on <= ${end}::date
    `)
  ).rows[0] as { v: string };
  forecast -= BigInt(payables.v);

  // Obligations falling due that month — as they stood before it began.
  const dues = await instancesBetween(db, spaceId, start, end, addDays(start, -1));
  for (const d of dues) {
    const settledBefore = (d.paidOn ?? d.settledAt?.slice(0, 10) ?? '9999-12-31') < start;
    if (d.state !== 'skipped' && !settledBefore) forecast -= BigInt(d.amountMinor);
  }

  // Income expected that month, from rules and expectations that existed before it began.
  const rules = await db
    .select()
    .from(incomeRules)
    .where(and(eq(incomeRules.spaceId, spaceId), lt(incomeRules.createdAt, new Date(`${start}T00:00:00Z`))));
  for (const r of rules) forecast += BigInt(r.amountMinor) * BigInt(instanceDates(r, start, end).length);
  const oneOffs = (
    await db.execute(sql`
      select coalesce(sum(amount_minor), 0)::text as v from ${expectedIncome}
       where space_id = ${spaceId} and rule_id is null and due_on between ${start}::date and ${end}::date and created_at < ${start}::date
    `)
  ).rows[0] as { v: string };
  forecast += BigInt(oneOffs.v);

  return { month, actualMinor: actual.toString(), baselineMinor: baseline.toString(), forecastMinor: forecast.toString() };
}
