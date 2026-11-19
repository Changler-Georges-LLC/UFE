import type { MoneyKind } from '@/lib/ledger';

/** US-052: how an account counts in what a month carries forward. */
export const CARRY_GROUPS = ['money', 'owed_to_you', 'stock', 'prepaid', 'fixed_assets', 'cards', 'owed_by_you', 'equity'] as const;
export type CarryGroup = (typeof CARRY_GROUPS)[number];

export interface RolloverAccount {
  id: string;
  code: string;
  name: string | null;
  templateKey: string | null;
  type: 'asset' | 'liability' | 'equity';
  moneyKind: MoneyKind | null;
  group: CarryGroup;
  openingMinor: string;
  movementMinor: string;
  closingMinor: string;
}

export interface RolloverView {
  month: string;
  openingOn: string;
  closingOn: string;
  complete: boolean;
  nextMonth: string;
  accounts: RolloverAccount[];
  carry: { group: CarryGroup; openingMinor: string; closingMinor: string }[];
  position: { openingMinor: string; closingMinor: string };
  resultMinor: string;
}

/** The month before, as YYYY-MM. */
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** US-053 / FR-106, FR-107: a month on any day of it. */
export interface MonthSummary {
  month: string;
  asOf: string;
  complete: boolean;
  daysElapsed: number;
  daysInMonth: number;
  incomeMinor: string;
  spendingMinor: string;
  earnedMinor: string;
  savings: { movedInMinor: string; movedOutMinor: string; netMinor: string };
  debt: { openingMinor: string; closingMinor: string; changeMinor: string; borrowedMinor: string; repaidMinor: string };
  carry: RolloverView['carry'];
  position: RolloverView['position'];
  nextMonth: string;
}

/** US-054 / FR-108: what a close checks, and how each blocker is named. */
export const CLOSE_CHECKS = ['drafts', 'reconciled', 'variances', 'controls', 'ecf', 'statements'] as const;
export const BLOCKER_KINDS = [
  'month_not_ended',
  'previous_month_open',
  'month_already_closed',
  'account_not_reconciled',
  'cash_not_counted',
  'variance_unresolved',
  'control_mismatch',
  'control_incident',
  'ecf_unreconciled',
] as const;
export type BlockerKind = (typeof BLOCKER_KINDS)[number];

export interface Blocker {
  kind: BlockerKind;
  month?: string;
  accountId?: string;
  accountName?: string | null;
  templateKey?: string | null;
  reconciliationId?: string;
  periodEnd?: string;
  varianceMinor?: string;
  control?: string;
  /** US-096: an accepted e-CF that does not match its sale's posted revenue. */
  documentId?: string;
  encf?: string;
  documentMinor?: string;
  postedMinor?: string;
}

/** FR-206: named at close without blocking it. */
export interface CloseNotice {
  kind: 'sale_without_ecf';
  saleId: string;
  reference: string;
  soldOn: string;
  totalMinor: string;
  ecfState: string | null;
}

export interface CloseView {
  id: string;
  month: string;
  periodStart: string;
  periodEnd: string;
  statementsHash: string;
  closedAt: string;
  closedByUserId: string;
  reopenedAt: string | null;
  reopenReason: string | null;
}

export interface CloseChecklist {
  month: string;
  periodStart: string;
  periodEnd: string;
  sequence: Blocker[];
  checks: { key: (typeof CLOSE_CHECKS)[number]; ok: boolean; blockers: Blocker[] }[];
  notices: CloseNotice[];
  canClose: boolean;
  close: CloseView | null;
  /** US-055: earlier closes of the month, reopened with a reason; their snapshots unchanged. */
  reopened: CloseView[];
  permissions: { close: boolean; reopen: boolean };
}

export interface StatementLine {
  code: string;
  name: string | null;
  templateKey: string | null;
  amountMinor: string;
}

/** US-056 / FR-111: a change made after a close, beside its unchanged snapshot. */
export const CHANGE_KINDS = ['correction', 'posted_while_reopened'] as const;
export interface ChangeView {
  entryId: string;
  kind: (typeof CHANGE_KINDS)[number];
  entryDate: string;
  recordedAt: string;
  description: string;
  amountMinor: string;
  reversalReason: string | null;
  reversalNote: string | null;
  original: { entryId: string; entryDate: string; description: string } | null;
}

export interface StatementsView {
  label: 'closed' | 'unclosed';
  statementsHash: string | null;
  closedAt: string | null;
  changedSinceClose: ChangeView[];
  statements: {
    month: string;
    periodEnd: string;
    balanceSheet: {
      assets: StatementLine[];
      liabilities: StatementLine[];
      equity: StatementLine[];
      totals: { assetsMinor: string; liabilitiesMinor: string; equityMinor: string; retainedMinor: string };
    };
    incomeStatement: { income: StatementLine[]; expenses: StatementLine[]; incomeMinor: string; expensesMinor: string; resultMinor: string };
  };
}

/** US-057 / FR-113, FR-115–FR-117: the fiscal year so far. */
export const MONTH_STATES = ['recorded', 'missing', 'before_record', 'in_progress'] as const;
export interface YearReview {
  period: { fiscalYearStart: string; asOf: string; fiscalYearStartMonth: number };
  available: boolean;
  unavailableReason: 'no_complete_month' | null;
  months: { month: string; state: (typeof MONTH_STATES)[number]; incomeMinor: string | null; spendingMinor: string | null; earnedMinor: string | null }[];
  coverage: { completeMonths: number; monthsInPeriod: number; missing: string[]; beforeRecord: string[]; recordStartsOn: string | null };
  confidence: { level: 'complete' | 'partial'; reasons: string[] };
  totals: { incomeMinor: string; spendingMinor: string; earnedMinor: string };
  monthlyAverage: { incomeMinor: string; spendingMinor: string; earnedMinor: string } | null;
  comparisons: { priorPeriod: Comparison; lastYear: Comparison };
}

/** US-058 / FR-114: a comparison, or why there is none. */
export const COMPARISON_ABSENCES = ['no_complete_month', 'prior_month_missing', 'prior_month_before_record', 'no_prior_year', 'no_comparable_months'] as const;
type Figures = { incomeMinor: string; spendingMinor: string; earnedMinor: string };
export interface Comparison {
  available: boolean;
  reason: (typeof COMPARISON_ABSENCES)[number] | null;
  months: { current: string; prior: string }[];
  excluded: { month: string; counterpart: string; reason: 'counterpart_missing' | 'counterpart_before_record' }[];
  current: Figures | null;
  prior: Figures | null;
  change: Figures | null;
}
