/** US-050: a bank statement imported, its movements confirmed, and the account reconciled. */
export const UNREADABLE_REASONS = ['date', 'amount', 'columns'] as const;
export const RECONCILIATION_STATES = ['balanced', 'unresolved', 'carried'] as const;
export type ReconciliationState = (typeof RECONCILIATION_STATES)[number];
export const VARIANCE_REASONS = ['in_transit', 'bank_error', 'under_review', 'other'] as const;
export type VarianceReason = (typeof VARIANCE_REASONS)[number];

export interface ImportView {
  id: string;
  accountId: string;
  fileName: string | null;
  createdAt: string;
  readableCount: number;
  newCount: number;
  alreadyRecordedCount: number;
  unreadable: { line: number; reason: (typeof UNREADABLE_REASONS)[number]; raw: string }[];
  periodStart: string | null;
  periodEnd: string | null;
  closingBalanceMinor: string | null;
}

export interface StatementLineView {
  id: string;
  accountId: string;
  postedOn: string;
  description: string;
  reference: string | null;
  /** Signed: into the account positive. */
  amountMinor: string;
  state: 'unmatched' | 'matched' | 'recorded';
  entryId: string | null;
  proposal: { entryId: string; entryDate: string; description: string } | null;
  /** E24 / FR-247: days it has waited, while unmatched. */
  ageDays: number | null;
  /** E24: brought by a bank connection — the provider transaction, and which part of it. */
  provider: { factId: string; provider: string; providerRef: string; part: 'movement' | 'fee' } | null;
}

export interface ReconciliationView {
  id: string;
  accountId: string;
  periodStart: string;
  periodEnd: string;
  statementClosingMinor: string;
  computedMinor: string;
  varianceMinor: string;
  state: ReconciliationState;
  varianceReason: VarianceReason | null;
  note: string | null;
  checkedAt: string;
  unmatchedInPeriod: number;
}

/** E24 / US-111: what a connected bank says about the account beyond its movements. */
export interface BankFeedView {
  holds: { factId: string; provider: string; date: string; amountMinor: string; description: string; ageDays: number }[];
  queue: { count: number; oldestDays: number | null };
  sources: { connectionId: string; accountRef: string; provider: string; lastReadAt: string | null; unavailable: { since: string; reason: string } | null }[];
}
