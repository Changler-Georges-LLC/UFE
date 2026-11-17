/**
 * E21: rule sets. A rule set is one domain's published figures (rates, caps, scales) for a span of
 * dates, each figure cited by at least one source row. Calculations read rule sets; they never carry
 * a rate of their own.
 */

export const RULE_DOMAINS = ['isr_salaried', 'tss_contributions', 'christmas_salary', 'itbis'] as const;
export type RuleDomain = (typeof RULE_DOMAINS)[number];

/**
 * The figures each domain must hold, every one a cited fact (AC-21.5).
 * Rates are basis points (1 % = 100); money is DOP minor units as a string.
 */
export const RULE_DOMAIN_KEYS: Record<RuleDomain, readonly string[]> = {
  isr_salaried: ['exemptAnnualMinor', 'brackets', 'monthlyMethod'],
  tss_contributions: ['sfsEmployeeBp', 'sfsEmployerBp', 'afpEmployeeBp', 'afpEmployerBp', 'contributionMinimumWageMinor', 'sfsCapMultiple', 'afpCapMultiple'],
  christmas_salary: ['fractionOfYear', 'payBy', 'isrExemptCapMinimumWages'],
  itbis: ['generalRateBp', 'reducedRateBp'],
};

export interface IsrBracket {
  /** Annual taxable income above which this bracket applies, in minor units. */
  overMinor: string;
  rateBp: number;
  /** Tax already due for everything below `overMinor`. */
  baseMinor: string;
}

/** The status a rule set is in. Only an active one can produce a new calculation. */
export const RULE_SET_STATUSES = ['draft', 'active', 'superseded', 'withdrawn'] as const;
export type RuleSetStatus = (typeof RULE_SET_STATUSES)[number];

/** FR-221: how sure the cited fact is, by where it was read. */
export const SOURCE_CONFIDENCES = ['official', 'secondary', 'unverified'] as const;
export type SourceConfidence = (typeof SOURCE_CONFIDENCES)[number];

/**
 * What a rule set can be used for today:
 * - `current`: active and within its review date, so it may calculate;
 * - `review_due`: active but past its review date (FR-220), so it refuses new calculations and its figures show stale;
 * - `superseded`: replaced by a correction (FR-225), so it replays old figures only;
 * - `withdrawn`: permanently out (FR-226);
 * - `draft`: not yet in force.
 */
export const RULE_STANDINGS = ['draft', 'current', 'review_due', 'superseded', 'withdrawn'] as const;
export type RuleStanding = (typeof RULE_STANDINGS)[number];

export function ruleStanding(set: { status: RuleSetStatus; reviewDueOn: string }, today: string): RuleStanding {
  if (set.status !== 'active') return set.status;
  return today > set.reviewDueOn ? 'review_due' : 'current';
}

/** Whether a rule set's span of dates covers a day. */
export function ruleCovers(set: { effectiveFrom: string; effectiveTo: string | null }, day: string): boolean {
  return set.effectiveFrom <= day && (set.effectiveTo === null || day <= set.effectiveTo);
}

/** AC-21.5: the domain's figures that no source row cites yet. Empty means the set may be activated. */
export function uncitedKeys(domain: RuleDomain, values: Record<string, unknown>, citedKeys: readonly string[]): string[] {
  const cited = new Set(citedKeys);
  const required = new Set([...RULE_DOMAIN_KEYS[domain], ...Object.keys(values)]);
  return [...required].filter((k) => !cited.has(k));
}
