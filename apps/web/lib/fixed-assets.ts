import type { DepreciationMethod } from '@ufe/shared';

/** US-118: one version of the policy an asset is depreciated by. */
export interface PolicyView {
  version: number;
  effectiveFrom: string;
  method: DepreciationMethod;
  usefulLifeMonths: number;
  residualMinor: string;
  reason: string | null;
  createdAt: string;
}

export interface AssetSummary {
  id: string;
  name: string;
  location: string | null;
  acquiredOn: string;
  costMinor: string;
  policy: PolicyView;
  accumulatedDepreciationMinor: string;
  impairedMinor: string;
  netBookValueMinor: string;
  nextPeriod: string | null;
  disposal: { disposedOn: string; proceedsMinor: string; gainLossMinor: string; entryId: string } | null;
}

export interface ScheduleRowView {
  period: string;
  policyVersion: number;
  amountMinor: string;
  accumulatedMinor: string;
  netBookValueMinor: string;
  posted: boolean;
  entryId: string | null;
}

export interface AssetDetail extends AssetSummary {
  fundingAccountId: string;
  acquisitionEntryId: string;
  policies: PolicyView[];
  schedule: { policyVersion: number; rows: ScheduleRowView[]; totals: { postedMinor: string; plannedMinor: string; scheduledMinor: string } };
  impairments: { id: string; impairedOn: string; amountMinor: string; basis: string; label: 'judgement'; entryId: string }[];
}

export interface RunResult {
  through: string;
  posted: { assetId: string; period: string; amountMinor: string; entryId: string }[];
  totalMinor: string;
  refused: { assetId: string; period: string; code: string }[];
}

/** Every refusal the register can give, each with words in every language. */
export const FIXED_ASSET_ERRORS = [
  'cost_invalid',
  'residual_above_cost',
  'date_in_future',
  'funding_account_invalid',
  'useful_life_too_short',
  'residual_above_book_value',
  'policy_unchanged',
  'month_not_over',
  'impairment_above_book_value',
  'before_acquisition',
  'proceeds_account_invalid',
  'depreciation_behind',
  'disposal_before_posted_month',
  'asset_disposed',
  'period_locked',
  'validation_failed',
  'generic',
] as const;
export type FixedAssetError = (typeof FIXED_ASSET_ERRORS)[number];

/** The month before the one `today` is in — the latest month depreciation can be posted for. */
export function lastEndedMonth(today: string): string {
  const [y, m] = today.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** `2026-10` → "octubre de 2026" in the reader's language. */
export function monthLabel(month: string, locale: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
}
