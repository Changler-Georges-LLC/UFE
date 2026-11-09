import type { ClaimStatus, ClaimStatusSource, CoverageSource, PolicyKind, PolicyState, PremiumCadence } from '@ufe/shared';

type StatusView = { status: ClaimStatus; source: ClaimStatusSource; reportedOn: string; note: string | null };

/** E25 / US-114: a policy as GET /v1/spaces/:id/insurance gives it. */
export interface Policy {
  id: string;
  insurer: string;
  policyNumber: string | null;
  kind: PolicyKind;
  insured: string;
  coverage: string | null;
  coverageSource: CoverageSource;
  currency: string;
  sumInsuredMinor: string | null;
  premiumMinor: string | null;
  premiumCadence: PremiumCadence | null;
  state: PolicyState;
  currentTerm: { startsOn: string; endsOn: string } | null;
  daysToEnd: number | null;
  endedOn: string | null;
  terms: { startsOn: string; endsOn: string }[];
  /** FR-259: two lanes, never one status. */
  claims: { id: string; claimNumber: string | null; incidentOn: string; description: string; byInsurer: { latest: StatusView | null; history: StatusView[] }; byUser: { latest: StatusView | null; history: StatusView[] } }[];
}

export const INSURANCE_ERRORS = ['term_order', 'date_future', 'before_incident', 'policy_ended'] as const;

export async function insuranceError(res: Response | null, t: { errors: Record<(typeof INSURANCE_ERRORS)[number] | 'generic', string> }): Promise<string> {
  const code = res ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
  const known = INSURANCE_ERRORS.find((k) => k === code);
  return known ? t.errors[known] : t.errors.generic;
}
