import type { AccountType } from './ledger';

/** US-124: a person's consolidation, and its report as `GET /me/consolidations/:id/report` returns it. */
export interface GroupView {
  id: string;
  name: string;
  presentationCurrency: string;
  members: { spaceId: string; name: string | null; functionalCurrency: string; rate: string; rateSource: string }[];
  eliminations: { id: string; description: string; effectiveOn: string; lines: { lineNo: number; entityId: string; accountId: string; direction: 'debit' | 'credit'; amountMinor: string }[] }[];
}

export interface Total {
  byEntity: { entityId: string; amountMinor: string }[];
  eliminationsMinor: string;
  consolidatedMinor: string;
}

export interface ConsolidationReport {
  group: GroupView;
  from: string;
  to: string;
  rows: { key: string; templateKey: string | null; name: string | null; type: AccountType; byEntity: { entityId: string; localMinor: string; amountMinor: string }[]; eliminationsMinor: string; consolidatedMinor: string }[];
  totals: Record<AccountType | 'result', Total>;
}

export const CONSOLIDATION_ERRORS = [
  'members_required',
  'rate_invalid',
  'entity_not_permitted',
  'business_only',
  'member_not_found',
  'elimination_unbalanced',
  'elimination_not_intercompany',
  'account_not_found',
  'period_invalid',
  'validation_failed',
  'generic',
] as const;
