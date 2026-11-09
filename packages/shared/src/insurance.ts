/**
 * E25 / US-114: insurance policies and claims — organised, kept from lapsing unnoticed, and never
 * interpreted. UFE records what a policy and a claim say; it never estimates a payout or reads an
 * exclusion on anyone's behalf (FR-260).
 */
export const POLICY_KINDS = ['health', 'life', 'vehicle', 'home', 'business', 'travel', 'other'] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

/** FR-258: where a policy's coverage came from. Only the person, until an insurer partner exists. */
export const COVERAGE_SOURCES = ['user_entered', 'partner_verified'] as const;
export type CoverageSource = (typeof COVERAGE_SOURCES)[number];

export const PREMIUM_CADENCES = ['monthly', 'quarterly', 'semiannual', 'annual', 'single'] as const;
export type PremiumCadence = (typeof PREMIUM_CADENCES)[number];

/** How a policy stands today — read from its terms, never stored. */
export const POLICY_STATES = ['active', 'renewing_soon', 'lapsed', 'ended'] as const;
export type PolicyState = (typeof POLICY_STATES)[number];
/** A renewal is raised this many days ahead. */
export const RENEWAL_DAYS_AHEAD = 30;

export const CLAIM_STATUSES = ['filed', 'in_review', 'info_requested', 'approved', 'partially_approved', 'denied', 'paid', 'closed'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** FR-259, AC-25.4: who said a claim stands where it does — the insurer, or the person. Never blended. */
export const CLAIM_STATUS_SOURCES = ['insurer', 'user'] as const;
export type ClaimStatusSource = (typeof CLAIM_STATUS_SOURCES)[number];

/** FR-260: no payout estimate and no reading of an exclusion — checked against every word the product shows. */
export const FORBIDDEN_INSURANCE_TERMS = [
  /indemnizaci[oó]n estimada/i,
  /pago estimado/i,
  /estimated (payout|settlement|payment)/i,
  /\bte (pagar[aá]n|cubrir[aá]n)\b/i,
  /\bwill (pay|cover) you\b/i,
  /\b(est[aá]|no est[aá]) cubierto por la exclusi[oó]n/i,
  /\bthe exclusion (applies|does not apply)\b/i,
];
