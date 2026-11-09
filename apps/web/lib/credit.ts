import type { CreditBureau, CreditItemKind, CreditItemStatus } from '@ufe/shared';

/** E25 / US-112: a recorded credit report, as GET /v1/spaces/:id/credit gives it — always the person's own. */
export interface CreditRecord {
  id: string;
  label: 'user_recorded';
  source: 'user_recorded';
  bureau: CreditBureau;
  bureauName: string | null;
  reportDate: string;
  note: string | null;
  retainUntil: string;
  createdAt: string;
  items: { lender: string; kind: CreditItemKind; status: CreditItemStatus; currency: string; balanceMinor: string | null; limitMinor: string | null; daysLate: number | null }[];
}

export const CREDIT_ERRORS = ['report_date_future', 'bureau_name_required'] as const;
