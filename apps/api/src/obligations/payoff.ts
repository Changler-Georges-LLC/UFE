import { monthlyInterest } from './debts.service';

export interface PlanDebt {
  id: string;
  lender: string;
  balanceMinor: bigint;
  annualRateBps: number;
  /** What the lender asks for each month; zero when none is set. */
  minimumMinor: bigint;
}

/** FR-054: the three orderings compared. */
export const STRATEGIES = ['highest_rate_first', 'lowest_balance_first', 'fixed_payment'] as const;
export type Strategy = (typeof STRATEGIES)[number];

export interface StrategyResult {
  strategy: Strategy;
  /** False when some debt is never paid off under this strategy (its payment does not beat its interest). */
  paysOff: boolean;
  months: number;
  /** `YYYY-MM` of the last payment; null when it never pays off. */
  endsOn: string | null;
  /** What goes out each month at the start: the budget, or for `fixed_payment` the sum of minimums. */
  monthlyMinor: string;
  totalPaidMinor: string;
  totalInterestMinor: string;
  /** Debts in the order they are paid off, with the month each is cleared. */
  payoffOrder: { debtId: string; lender: string; month: number; endsOn: string }[];
  /** Debts that never clear, with the reason. */
  neverPaid: { debtId: string; lender: string; reason: 'payment_below_interest' }[];
}

/** Longest a projection runs before saying a debt does not get paid. */
export const MAX_MONTHS = 600;

/** `YYYY-MM` plus `delta` months. */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

const byRate = (a: PlanDebt, b: PlanDebt) => b.annualRateBps - a.annualRateBps || cmp(a.balanceMinor, b.balanceMinor) || a.lender.localeCompare(b.lender);
const byBalance = (a: PlanDebt, b: PlanDebt) => cmp(a.balanceMinor, b.balanceMinor) || b.annualRateBps - a.annualRateBps || a.lender.localeCompare(b.lender);
function cmp(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Projects paying off `debts` month by month from `startMonth`. Each month every balance accrues a
 * month of interest (balance × rate ÷ 12, as repayments do), then payments go out:
 * - `highest_rate_first` / `lowest_balance_first`: every debt gets its minimum, and the rest of the
 *   monthly budget goes to the debt first in that ordering, cascading as each one clears — money freed
 *   by a cleared debt keeps working on the next;
 * - `fixed_payment`: every debt gets its own minimum and nothing more; money freed is not redirected.
 * A projection, never a promise (FR-055): it assumes no new borrowing, no rate changes and payments
 * every month.
 */
export function simulate(strategy: Strategy, debts: PlanDebt[], monthlyBudgetMinor: bigint, startMonth: string): StrategyResult {
  const open = debts.filter((d) => d.balanceMinor > 0n);
  const order = strategy === 'lowest_balance_first' ? [...open].sort(byBalance) : [...open].sort(byRate);
  const balance = new Map(open.map((d) => [d.id, d.balanceMinor]));
  const cleared = new Map<string, number>();
  let paid = 0n;
  let interest = 0n;
  let month = 0;

  while (month < MAX_MONTHS && [...balance.values()].some((b) => b > 0n)) {
    month++;
    for (const d of open) {
      const b = balance.get(d.id)!;
      if (b === 0n) continue;
      const i = monthlyInterest(b, d.annualRateBps);
      interest += i;
      balance.set(d.id, b + i);
    }
    let budget = strategy === 'fixed_payment' ? null : monthlyBudgetMinor;
    // Minimums first, on every debt still owed.
    for (const d of open) {
      const b = balance.get(d.id)!;
      if (b === 0n) continue;
      const pay = d.minimumMinor < b ? d.minimumMinor : b;
      balance.set(d.id, b - pay);
      paid += pay;
      if (budget !== null) budget -= pay;
    }
    // The rest of the budget goes down the ordering.
    if (budget !== null) {
      for (const d of order) {
        if (budget <= 0n) break;
        const b = balance.get(d.id)!;
        if (b === 0n) continue;
        const pay = budget < b ? budget : b;
        balance.set(d.id, b - pay);
        paid += pay;
        budget -= pay;
      }
    }
    for (const d of open) if (balance.get(d.id) === 0n && !cleared.has(d.id)) cleared.set(d.id, month);
  }

  const neverPaid = open.filter((d) => !cleared.has(d.id)).map((d) => ({ debtId: d.id, lender: d.lender, reason: 'payment_below_interest' as const }));
  const paysOff = neverPaid.length === 0;
  return {
    strategy,
    paysOff,
    months: paysOff ? month : MAX_MONTHS,
    endsOn: paysOff && month > 0 ? shiftMonth(startMonth, month - 1) : null,
    monthlyMinor: (strategy === 'fixed_payment' ? open.reduce((s, d) => s + d.minimumMinor, 0n) : monthlyBudgetMinor).toString(),
    totalPaidMinor: paid.toString(),
    totalInterestMinor: interest.toString(),
    payoffOrder: [...cleared.entries()]
      .sort((a, b) => a[1] - b[1])
      .map(([id, m]) => {
        const d = open.find((x) => x.id === id)!;
        return { debtId: id, lender: d.lender, month: m, endsOn: shiftMonth(startMonth, m - 1) };
      }),
    neverPaid,
  };
}
