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
