import type { LedgerAccount } from './ledger';

/** FR-039: the four deduction types a payslip line can have. */
export const DEDUCTION_TYPES = ['income_tax', 'health', 'pension', 'other'] as const;
export type DeductionType = (typeof DEDUCTION_TYPES)[number];

export interface PayslipView {
  id: string;
  employer: string;
  payDate: string;
  reliability: 'received' | 'expected' | 'non_recurring';
  categoryAccountId: string;
  depositAccountId: string;
  grossMinor: string;
  deductionsMinor: string;
  netMinor: string;
  deductions: { lineNo: number; type: DeductionType; name: string; amountMinor: string }[];
  entryId: string;
  reversalEntryId: string | null;
  createdAt: string;
}

export interface PayslipYear {
  year: number;
  payslips: PayslipView[];
  totals: {
    count: number;
    grossMinor: string;
    deductionsMinor: string;
    netMinor: string;
    byType: Record<DeductionType, string>;
  };
}

/**
 * FR-038: net is worked out, never typed. Mirrors the API so the form shows the same figure it
 * will save; amounts that are not filled in yet count as zero, and a missing gross gives no net.
 */
export function payslipNet(grossMinor: string | null, deductionMinors: (string | null)[]): {
  deductionsMinor: string;
  netMinor: string | null;
} {
  const deducted = deductionMinors.reduce((s, d) => s + (d ? BigInt(d) : 0n), 0n);
  return {
    deductionsMinor: deducted.toString(),
    netMinor: grossMinor ? (BigInt(grossMinor) - deducted).toString() : null,
  };
}

/** Where net pay can arrive: a money account that is yours, never a card you owe on. */
export function depositAccounts(accounts: LedgerAccount[]): LedgerAccount[] {
  return accounts.filter((a) => a.moneyKind && a.moneyKind !== 'credit_card' && !a.isGroup && !a.archived);
}

/** `?anio=2025` on the page; anything else is this year. */
export function yearFromParam(value: unknown, thisYear: number): number {
  const n = typeof value === 'string' && /^\d{4}$/.test(value) ? Number(value) : NaN;
  return n >= 1900 && n <= thisYear ? n : thisYear;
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
  month: string;
  recurringMinor: string;
  nonRecurringMinor: string;
  inProgress: boolean;
}

export interface IncomeMonths {
  months: IncomeMonth[];
  sources: { source: string; totalMinor: string; nonRecurringMinor: string; count: number; lastReceivedOn: string }[];
  includesNonRecurring: boolean;
  typical: {
    medianMinor: string | null;
    averageMinor: string | null;
    monthsConsidered: number;
    reason: 'not_enough_history' | null;
  };
  thisMonth: { minor: string; vsTypicalMinor: string | null };
}

/** `?tipo=otro` opens the other-income form; anything else is the payslip. */
export type IncomeTab = 'payslip' | 'other';
export function tabFromParam(value: unknown): IncomeTab {
  return value === 'otro' ? 'other' : 'payslip';
}

/** FR-048: one-offs stay out of the comparison unless `?unicos=1`. */
export function includeOneOffFromParam(value: unknown): boolean {
  return value === '1';
}

/** The income accounts a record can be credited to. */
export function incomeCategories(accounts: LedgerAccount[]): LedgerAccount[] {
  return accounts.filter((a) => a.type === 'income' && !a.isGroup && !a.archived);
}

/**
 * Bar heights as percentages of the tallest thing drawn — a month's full bar or the typical line —
 * so the typical marker always fits. Bigint math, then one division per bar.
 */
export function barScale(months: IncomeMonth[], typicalMinor: string | null) {
  const totals = months.map((m) => BigInt(m.recurringMinor) + BigInt(m.nonRecurringMinor));
  const max = [...totals, typicalMinor ? BigInt(typicalMinor) : 0n].reduce((a, b) => (b > a ? b : a), 0n);
  const pct = (v: bigint) => (max === 0n ? 0 : Number((v * 10000n) / max) / 100);
  return {
    bars: months.map((m) => ({ regular: pct(BigInt(m.recurringMinor)), oneOff: pct(BigInt(m.nonRecurringMinor)) })),
    typical: typicalMinor ? pct(BigInt(typicalMinor)) : null,
  };
}
