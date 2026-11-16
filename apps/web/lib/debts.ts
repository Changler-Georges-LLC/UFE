import type { DueInstance } from './obligations';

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
  outstandingMinor: string;
  paid: { principalMinor: string; interestMinor: string; feeMinor: string; count: number };
  nextSplit: { interestMinor: string; principalMinor: string } | null;
  obligationId: string | null;
  nextInstalment: DueInstance | null;
  repayments: RepaymentView[];
  createdAt: string;
}

/**
 * A yearly rate as people write it — "18.5", "18,5", "18" — into basis points (1850), exact to the
 * hundredth of a percent. Anything else is null.
 */
export function percentToBps(input: string): number | null {
  const m = input.trim().replace(',', '.').match(/^(\d{1,3})(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bps <= 100_000 ? bps : null;
}

/** Basis points back to a percentage for display: 1850 → "18.5". */
export function bpsToPercent(bps: number, locale: string): string {
  return new Intl.NumberFormat(locale === 'es' ? 'es-DO' : locale, { maximumFractionDigits: 2 }).format(bps / 100);
}

/** How much of what was paid lowered the debt, as a share 0–100 of principal plus interest and fees. */
export function principalShare(paid: DebtView['paid']): number {
  const principal = BigInt(paid.principalMinor);
  const all = principal + BigInt(paid.interestMinor) + BigInt(paid.feeMinor);
  return all === 0n ? 0 : Number((principal * 1000n) / all) / 10;
}

export type Strategy = 'highest_rate_first' | 'lowest_balance_first' | 'fixed_payment';

export interface StrategyResult {
  strategy: Strategy;
  paysOff: boolean;
  months: number;
  endsOn: string | null;
  monthlyMinor: string;
  totalPaidMinor: string;
  totalInterestMinor: string;
  payoffOrder: { debtId: string; lender: string; month: number; endsOn: string }[];
  neverPaid: { debtId: string; lender: string; reason: 'payment_below_interest' }[];
}

export interface PayoffPlan {
  projection: true;
  startMonth: string;
  monthlyBudgetMinor: string;
  minimumsMinor: string;
  debts: { id: string; lender: string; balanceMinor: string; annualRateBps: number; minimumMinor: string }[];
  strategies: StrategyResult[];
  cheapest: Strategy | null;
  assumptions: string[];
}

/** What the cheapest plan saves in interest against paying just the payments; null when it cannot be said. */
export function savingsVsMinimums(plan: Pick<PayoffPlan, 'strategies' | 'cheapest'>): bigint | null {
  const best = plan.strategies.find((s) => s.strategy === plan.cheapest);
  const fixed = plan.strategies.find((s) => s.strategy === 'fixed_payment');
  if (!best || !fixed || !fixed.paysOff || best.strategy === 'fixed_payment') return null;
  const saved = BigInt(fixed.totalInterestMinor) - BigInt(best.totalInterestMinor);
  return saved > 0n ? saved : null;
}
