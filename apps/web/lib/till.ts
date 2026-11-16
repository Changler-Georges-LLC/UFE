import type { CashCountReason } from '@/lib/ledger';

/** US-051: the till's day, as the API reports it. */
export const TILL_STATUSES = ['not_counted', 'balanced', 'short', 'over'] as const;
export type TillStatus = (typeof TILL_STATUSES)[number];

export interface TillCountView {
  id: string;
  date: string;
  createdAt: string;
  expectedMinor: string;
  countedMinor: string;
  varianceMinor: string;
  reason: CashCountReason | null;
  note: string | null;
  denominations: Record<string, number> | null;
}

export interface TillDayView {
  accountId: string;
  date: string;
  openingMinor: string;
  cashSalesMinor: string;
  otherInMinor: string;
  outMinor: string;
  differencesMinor: string;
  expectedMinor: string;
  status: TillStatus;
  counts: TillCountView[];
  recent: TillCountView[];
}
