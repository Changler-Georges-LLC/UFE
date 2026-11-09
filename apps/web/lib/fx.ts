/** US-120: foreign balances, the revaluation policy and each month's revaluation, as `GET /fx` returns them. */
export interface FxPolicyView {
  version: number;
  rateSource: string;
  postingAccountId: string;
  accountIds: string[];
  createdAt: string;
}

export interface FxView {
  functionalCurrency: string;
  policy: FxPolicyView | null;
  policies: FxPolicyView[];
  balances: { accountId: string; currency: string; foreignMinor: string; bookMinor: string }[];
  revaluations: {
    id: string;
    month: string;
    currency: string;
    rate: string;
    rateSource: string;
    policyVersion: number;
    entryId: string | null;
    lines: { accountId: string; foreignMinor: string; bookBeforeMinor: string; bookAfterMinor: string; adjustmentMinor: string }[];
    netMinor: string;
    createdAt: string;
  }[];
}

export const FX_ERRORS = [
  'fx_rate_required',
  'fx_amount_mismatch',
  'foreign_amount_required',
  'fx_one_currency',
  'non_monetary_item',
  'not_foreign_currency',
  'posting_account_invalid',
  'policy_required',
  'rate_missing',
  'month_not_over',
  'later_revaluation_exists',
  'already_revalued',
  'period_locked',
  'validation_failed',
  'generic',
] as const;

/** The pesos a dollar balance stands at in the books, per dollar — what it was carried at, not a quote. */
export function carriedRate(bookMinor: string, foreignMinor: string): string | null {
  const f = BigInt(foreignMinor);
  if (f === 0n) return null;
  const scaled = (BigInt(bookMinor) * 10000n) / f;
  const whole = scaled / 10000n;
  return `${whole}.${(scaled % 10000n).toString().padStart(4, '0')}`;
}
