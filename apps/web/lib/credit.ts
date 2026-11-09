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

/** US-113: a dispute and its timeline, as GET /v1/spaces/:id/credit/disputes gives it. */
export interface Dispute {
  id: string;
  recordId: string | null;
  lender: string;
  bureau: CreditBureau | null;
  bureauName: string | null;
  claimKind: import('@ufe/shared').DisputeClaim;
  claim: string;
  openedOn: string;
  status: 'open' | 'closed';
  outcome: { outcome: import('@ufe/shared').DisputeOutcome; on: string } | null;
  waiting: { since: string; party: import('@ufe/shared').DisputeParty | null; expectedBy: string | null; overdue: boolean } | null;
  events: {
    id: string;
    kind: import('@ufe/shared').DisputeEventKind;
    occurredOn: string;
    party: import('@ufe/shared').DisputeParty | null;
    summary: string;
    expectedBy: string | null;
    document: { filename: string; contentType: string; sizeBytes: number } | null;
    recordedAt: string;
  }[];
}

/** Which dispute errors have their own words. */
export const DISPUTE_ERRORS = ['date_future', 'before_opening', 'expected_before_sent', 'dispute_closed', 'unsupported_type', 'too_large'] as const;

/** The message for a failed dispute request. */
export async function disputeError(res: Response | null, t: { errors: Record<(typeof DISPUTE_ERRORS)[number] | 'generic', string> }): Promise<string> {
  const code = res ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
  const known = DISPUTE_ERRORS.find((k) => k === code);
  return known ? t.errors[known] : t.errors.generic;
}
