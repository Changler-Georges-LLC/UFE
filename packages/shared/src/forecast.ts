/**
 * E29 / FR-293: what a projection is built from, each an input a person can disagree with.
 * `expected_income`: income rules and one-off expectations. `receivable`: a customer's open invoices.
 * `obligation`: bills and commitments coming due. `payable`: a supplier's open bills. `usual_in` /
 * `usual_out`: everything else that came in and went out, at its recent monthly average.
 */
export const ASSUMPTION_KINDS = ['expected_income', 'receivable', 'obligation', 'payable', 'usual_in', 'usual_out'] as const;
export type AssumptionKind = (typeof ASSUMPTION_KINDS)[number];

/**
 * FR-294, AC-29.4: an assumption the record does not back. `unfunded`: money counted on from someone who
 * pays late, or is late now. `contradicted`: income expected again when recent instances never came.
 */
export const ASSUMPTION_FLAGS = ['unfunded', 'contradicted'] as const;
export type AssumptionFlag = (typeof ASSUMPTION_FLAGS)[number];

/** FR-291: the naive baseline — recent history carried forward in a straight line. */
export const BASELINE_METHOD = 'mean_monthly_change' as const;
export const BASELINE_MONTHS = 3;

/**
 * FR-297, AC-29.5: a projection describes; it never recommends a scenario or a decision. Any of these on a
 * projection surface, in any language, fails the build.
 */
export const FORBIDDEN_RECOMMENDATION_TERMS = [
  /deber[ií]as/i,
  /te (recomendamos|sugerimos|aconsejamos)/i,
  /\brecomendad[oa]\b/i,
  /la mejor opci[oó]n/i,
  /\byou should\b/i,
  /\bwe (recommend|suggest|advise)\b/i,
  /\brecommended\b/i,
  /\bbest option\b/i,
  /vous devriez/i,
  /nous (recommandons|conseillons|sugg[eé]rons)/i,
  /meilleure option/i,
];
