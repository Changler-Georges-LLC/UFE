import { Injectable, Inject } from '@nestjs/common';
import { type AssumptionFlag, type AssumptionKind, BASELINE_METHOD, BASELINE_MONTHS } from '@ufe/shared';
import { sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { Database, DB } from '../db/database';
import { addMonths, lastDayOf } from '../fixed-assets/schedule';
import { addDays } from '../income/schedule';
import { ExpectedIncomeService } from '../income/expected.service';
import { instancesBetween, isOpen } from '../obligations/instances';
import { SpacesService } from '../spaces/spaces.service';
import { Evaluation, evaluate } from './backtest';

export interface Assumption {
  /** Stable across reads, so a person can exclude or scale this one input and come back to it. */
  id: string;
  kind: AssumptionKind;
  /** Who or what it is about: a customer, a supplier, a payee, an income source. */
  label: string | null;
  /** Signed: money in positive, money out negative — per projected month. */
  monthly: string[];
  totalMinor: string;
  /** FR-293: its share of everything the projection moves, as a whole percentage. */
  sharePercent: number;
  rank: number;
  /** FR-294, AC-29.4: what the record does not back. */
  flags: AssumptionFlag[];
  /** The facts behind it, for the person to check — dates, counts, averages. */
  basis: Record<string, string | number>;
  /** What the person changed: left out, or scaled by a percentage. */
  override: { excluded: boolean; percent: number };
}

export interface Forecast {
  asOf: string;
  months: string[];
  currentCashMinor: string;
  history: { month: string; netMinor: string }[];
  /**
   * FR-291, FR-292, AC-29.1: the naive baseline, carried with every projection. Null only when there is no
   * history to draw it from — and then there is no projection either.
   */
  baseline: { method: typeof BASELINE_METHOD; monthsUsed: string[]; monthlyChangeMinor: string; series: string[] } | null;
  /**
   * End-of-month cash under the assumptions. Absent whenever the baseline is — and, by FR-298, whenever the
   * forecast has not beaten the baseline on the pilot set.
   */
  projection: { series: string[] } | null;
  /** US-126 / FR-298: the forecast's track record against the baseline, month by month. */
  evaluation: Evaluation;
  assumptions: Assumption[];
}

export interface ForecastOptions {
  months: number;
  exclude?: string[];
  scale?: Record<string, number>;
}

/**
 * E29 / US-125 / FR-291–FR-294, FR-297: where the money is headed, month by month — and what that rests
 * on. Every projection carries the naive baseline beside it (a projection without one is never produced);
 * every input is named, ranked by how much it moves the result, open to being left out or scaled, and
 * flagged when the record does not back it. It describes; it never recommends.
 */
@Injectable()
export class ForecastService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly expected: ExpectedIncomeService,
  ) {}

  async forecast(userId: string, spaceId: string, options: ForecastOptions): Promise<Forecast> {
    const { scenarioSeries: _, ...forecast } = await this.build(userId, spaceId, options);
    return forecast;
  }

  /**
   * US-127: the person's own scenario — the inputs as they changed them, carried to month ends, beside the
   * baseline. It is their belief, not the product's forecast, so it is computed whether or not the forecast
   * has beaten its baseline; it is never computed without a baseline (INV-38).
   */
  async scenario(userId: string, spaceId: string, options: ForecastOptions): Promise<Forecast & { scenarioSeries: string[] | null }> {
    return this.build(userId, spaceId, options);
  }

  private async build(userId: string, spaceId: string, options: ForecastOptions): Promise<Forecast & { scenarioSeries: string[] | null }> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const thisMonth = today.slice(0, 7);
    const months = Array.from({ length: options.months }, (_, i) => addMonths(thisMonth, i));
    const horizonEnd = lastDayOf(months[months.length - 1]!);
    // What is left of this month, for flows that run at a monthly rate.
    const daysIn = Number(lastDayOf(thisMonth).slice(8));
    const remaining = daysIn - Number(today.slice(8)) + 1;
    const share = (minor: bigint, i: number) => (i === 0 ? (minor * BigInt(remaining)) / BigInt(daysIn) : minor);
    const slot = (date: string) => Math.max(0, months.indexOf(date.slice(0, 7)));

    const cash = (
      await this.db.execute(sql`
        select coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end), 0)::text as balance
          from journal_lines l join accounts a on a.id = l.account_id
         where a.space_id = ${spaceId} and a.money_kind is not null and a.money_kind <> 'credit_card'
      `)
    ).rows[0] as { balance: string };
    const currentCash = BigInt(cash.balance);

    // History: each full month's change in money, and the part of it no other assumption already covers.
    const historyMonths = Array.from({ length: 6 }, (_, i) => addMonths(thisMonth, i - 6));
    const flows = (
      await this.db.execute(sql`
        select to_char(e.entry_date, 'YYYY-MM') as month,
               sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end)::text as net,
               coalesce(sum(case when l.direction = 'debit' and not e.covered then l.amount_minor end), 0)::text as usual_in,
               coalesce(sum(case when l.direction = 'credit' and not e.covered then l.amount_minor end), 0)::text as usual_out
          from journal_lines l
          join accounts a on a.id = l.account_id
          join (
            select e.*, (
              e.is_transfer
              or exists (select 1 from sale_payments p where p.entry_id = e.id)
              or exists (select 1 from bill_payments p where p.entry_id = e.id)
              or exists (select 1 from income_records r join expected_income x on x.income_record_id = r.id where r.entry_id = e.id)
              or exists (select 1 from spends s join obligation_instances i on i.spend_id = s.id where s.entry_id = e.id)
              or exists (select 1 from debt_repayments d join obligation_instances i on i.repayment_id = d.id where d.entry_id = e.id)
            ) as covered from journal_entries e where e.space_id = ${spaceId}
          ) e on e.id = l.entry_id
         where a.space_id = ${spaceId} and a.money_kind is not null and a.money_kind <> 'credit_card'
           and e.entry_date >= ${`${historyMonths[0]}-01`}::date and e.entry_date < ${`${thisMonth}-01`}::date
         group by 1
      `)
    ).rows as { month: string; net: string; usual_in: string; usual_out: string }[];
    const first = (
      await this.db.execute(sql`select to_char(min(entry_date), 'YYYY-MM') as month from journal_entries where space_id = ${spaceId}`)
    ).rows[0] as { month: string | null };
    // Only months the space existed for count: an empty month before the first entry is not "nothing happened".
    const lived = historyMonths.filter((m) => first.month !== null && m >= first.month);
    const history = lived.map((m) => ({ month: m, netMinor: flows.find((f) => f.month === m)?.net ?? '0' }));
    const recent = lived.slice(-BASELINE_MONTHS);

    const assumptions: Omit<Assumption, 'sharePercent' | 'rank' | 'override'>[] = [];
    const blank = () => months.map(() => 0n);
    const push = (id: string, kind: AssumptionKind, label: string | null, monthly: bigint[], flags: AssumptionFlag[], basis: Record<string, string | number>) => {
      if (monthly.every((v) => v === 0n)) return;
      assumptions.push({ id, kind, label, monthly: monthly.map(String), totalMinor: monthly.reduce((s, v) => s + v, 0n).toString(), flags, basis });
    };

    // Expected income, by rule or one-off; a source whose recent instances never came is contradicted.
    const days = Math.max(1, Math.round((Date.parse(`${horizonEnd}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000));
    const outlook = await this.expected.outlook(userId, spaceId, days);
    const sources = new Map<string, { label: string; monthly: bigint[]; next: string }>();
    for (const item of outlook.upcoming) {
      const id = item.ruleId ? `expected_income:rule:${item.ruleId}` : `expected_income:one:${item.expectedId}`;
      const s = sources.get(id) ?? { label: item.source, monthly: blank(), next: item.dueOn };
      s.monthly[slot(item.dueOn)]! += BigInt(item.amountMinor);
      sources.set(id, s);
    }
    for (const [id, s] of sources) {
      const ruleId = id.startsWith('expected_income:rule:') ? id.slice('expected_income:rule:'.length) : null;
      const missed = outlook.missed.filter((m) => (ruleId ? m.ruleId === ruleId : `expected_income:one:${m.expectedId}` === id)).length;
      push(id, 'expected_income', s.label, s.monthly, missed > 0 ? ['contradicted'] : [], { next: s.next, missedRecently: missed });
    }

    // Receivables, by customer: collected on each invoice's due date — overdue ones in the first month.
    const open = (
      await this.db.execute(sql`
        select s.id, s.customer_id as "customerId", c.name as customer, s.due_on as "dueOn",
               (s.total_minor - coalesce((select sum(p.amount_minor + p.discount_minor) from sale_payments p where p.sale_id = s.id), 0)
                              - coalesce((select sum(w.amount_minor) from sale_write_offs w where w.sale_id = s.id), 0))::text as outstanding
          from sales s left join customers c on c.id = s.customer_id
         where s.space_id = ${spaceId} and s.kind = 'credit' and s.state <> 'cancelled'
      `)
    ).rows as { id: string; customerId: string | null; customer: string | null; dueOn: string | null; outstanding: string }[];
    // How each customer has paid before: days past due, on average, of invoices settled.
    const habits = (
      await this.db.execute(sql`
        select s.customer_id as "customerId",
               avg(greatest(0, (select max(p.paid_on) from sale_payments p where p.sale_id = s.id) - s.due_on))::float as "daysLate",
               count(*)::int as invoices
          from sales s
         where s.space_id = ${spaceId} and s.kind = 'credit' and s.due_on is not null
           and exists (select 1 from sale_payments p where p.sale_id = s.id)
           and (s.total_minor - coalesce((select sum(p.amount_minor + p.discount_minor) from sale_payments p where p.sale_id = s.id), 0)) <= 0
         group by 1
      `)
    ).rows as { customerId: string | null; daysLate: number; invoices: number }[];
    const byCustomer = new Map<string, { label: string | null; monthly: bigint[]; overdue: number; invoices: number }>();
    for (const r of open) {
      const amount = BigInt(r.outstanding);
      if (amount <= 0n) continue;
      const key = r.customerId ?? 'none';
      const c = byCustomer.get(key) ?? { label: r.customer, monthly: blank(), overdue: 0, invoices: 0 };
      const due = r.dueOn ?? today;
      if (due > horizonEnd) continue;
      c.monthly[slot(due < today ? today : due)]! += amount;
      if (due < today) c.overdue += 1;
      c.invoices += 1;
      byCustomer.set(key, c);
    }
    for (const [key, c] of byCustomer) {
      const habit = habits.find((h) => (h.customerId ?? 'none') === key);
      const daysLate = Math.round(habit?.daysLate ?? 0);
      // AC-29.4: counting on payment by the due date from a customer who has not paid that way is unfunded.
      const flags: AssumptionFlag[] = c.overdue > 0 || daysLate > 0 ? ['unfunded'] : [];
      push(`receivable:${key}`, 'receivable', c.label, c.monthly, flags, { openInvoices: c.invoices, overdueInvoices: c.overdue, averageDaysLate: daysLate });
    }

    // Obligations coming due, by obligation; ones already late fall in the first month.
    const dues = (await instancesBetween(this.db, spaceId, addDays(today, -62), horizonEnd, today)).filter(isOpen);
    const byObligation = new Map<string, { label: string; monthly: bigint[]; count: number }>();
    for (const d of dues) {
      const o = byObligation.get(d.obligationId) ?? { label: d.payee, monthly: blank(), count: 0 };
      o.monthly[slot(d.dueOn < today ? today : d.dueOn)]! -= BigInt(d.amountMinor);
      o.count += 1;
      byObligation.set(d.obligationId, o);
    }
    for (const [id, o] of byObligation) push(`obligation:${id}`, 'obligation', o.label, o.monthly, [], { instances: o.count });

    // Payables, by supplier: paid on each bill's due date — overdue ones in the first month.
    const bills = (
      await this.db.execute(sql`
        select b.supplier_id as "supplierId", s.name as supplier, b.due_on as "dueOn",
               (b.total_minor - coalesce((select sum(p.amount_minor) from bill_payments p where p.bill_id = b.id), 0))::text as outstanding
          from supplier_bills b join suppliers s on s.id = b.supplier_id
         where b.space_id = ${spaceId} and b.state <> 'cancelled'
      `)
    ).rows as { supplierId: string; supplier: string; dueOn: string; outstanding: string }[];
    const bySupplier = new Map<string, { label: string; monthly: bigint[]; count: number }>();
    for (const b of bills) {
      const amount = BigInt(b.outstanding);
      if (amount <= 0n || b.dueOn > horizonEnd) continue;
      const s = bySupplier.get(b.supplierId) ?? { label: b.supplier, monthly: blank(), count: 0 };
      s.monthly[slot(b.dueOn < today ? today : b.dueOn)]! -= amount;
      s.count += 1;
      bySupplier.set(b.supplierId, s);
    }
    for (const [id, s] of bySupplier) push(`payable:${id}`, 'payable', s.label, s.monthly, [], { openBills: s.count });

    // Everything else, at its recent monthly average — the part no assumption above already covers.
    if (recent.length) {
      const avg = (k: 'usual_in' | 'usual_out') => recent.reduce((s, m) => s + BigInt(flows.find((f) => f.month === m)?.[k] ?? '0'), 0n) / BigInt(recent.length);
      const inAvg = avg('usual_in');
      const outAvg = avg('usual_out');
      push('usual_in', 'usual_in', null, months.map((_, i) => share(inAvg, i)), [], { monthlyAverageMinor: inAvg.toString(), months: recent.length });
      push('usual_out', 'usual_out', null, months.map((_, i) => -share(outAvg, i)), [], { monthlyAverageMinor: outAvg.toString(), months: recent.length });
    }

    // The person's disagreements: an input left out, or scaled.
    const excluded = new Set(options.exclude ?? []);
    const applied = assumptions.map((a) => {
      const percent = excluded.has(a.id) ? 0 : (options.scale?.[a.id] ?? 100);
      const monthly = a.monthly.map((v) => (BigInt(v) * BigInt(Math.round(percent * 100))) / 10_000n);
      return { ...a, effective: monthly, override: { excluded: excluded.has(a.id), percent: excluded.has(a.id) ? 0 : percent } };
    });
    const weight = (a: (typeof applied)[number]) => a.effective.reduce((s, v) => s + (v < 0n ? -v : v), 0n);
    const totalWeight = applied.reduce((s, a) => s + weight(a), 0n);
    const ranked = [...applied].sort((a, b) => (weight(b) > weight(a) ? 1 : weight(b) < weight(a) ? -1 : a.id.localeCompare(b.id)));

    // FR-291, FR-292: the baseline — and without it, no projection.
    const baseline = recent.length
      ? (() => {
          const change = recent.reduce((s, m) => s + BigInt(history.find((h) => h.month === m)!.netMinor), 0n) / BigInt(recent.length);
          let running = currentCash;
          const series = months.map((_, i) => (running += share(change, i)).toString());
          return { method: BASELINE_METHOD, monthsUsed: recent, monthlyChangeMinor: change.toString(), series };
        })()
      : null;
    // FR-298: withdrawn, not disclaimed — a forecast that has not beaten the straight line is not shown.
    const evaluation = await evaluate(this.db, spaceId, today);
    let running = currentCash;
    const series = baseline ? months.map((_, i) => (running += applied.reduce((s, a) => s + a.effective[i]!, 0n)).toString()) : null;
    const projection = series && evaluation.verdict === 'beats_baseline' ? { series } : null;

    return {
      asOf: today,
      months,
      currentCashMinor: currentCash.toString(),
      history,
      baseline,
      projection,
      scenarioSeries: series,
      evaluation,
      assumptions: ranked.map((a, i) => ({
        id: a.id,
        kind: a.kind,
        label: a.label,
        monthly: a.monthly,
        totalMinor: a.totalMinor,
        sharePercent: totalWeight === 0n ? 0 : Number((weight(a) * 100n + totalWeight / 2n) / totalWeight),
        rank: i + 1,
        flags: a.flags,
        basis: a.basis,
        override: a.override,
      })),
    };
  }
}
