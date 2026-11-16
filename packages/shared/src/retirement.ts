/**
 * E25 / US-115: a worker's contribution history and fund balance, each with its source; gaps asked
 * about, never concluded; a projection that states its assumptions and never promises a pension.
 */
export const RETIREMENT_SOURCES = ['user_reported', 'statement'] as const;
export type RetirementSource = (typeof RETIREMENT_SOURCES)[number];

/** FR-262: how a person may answer the question a gap asks — their answer, not a finding. */
export const GAP_ANSWERS = ['not_employed', 'employer_did_not_report', 'not_recorded_yet', 'other'] as const;
export type GapAnswer = (typeof GAP_ANSWERS)[number];

/** FR-263: what a projection may assume, within sane bounds. Basis points a year; whole years. */
export const PROJECTION_LIMITS = { maxAnnualReturnBp: 2000, maxYears: 50 } as const;
export const DEFAULT_ANNUAL_RETURN_BP = 400;

/** FR-263: no projection asserts an entitlement or a pension amount — checked against every word shown. */
export const FORBIDDEN_RETIREMENT_TERMS = [
  /tendr[aá]s derecho/i,
  /\byou (are|will be) entitled\b/i,
  /tu pensi[oó]n ser[aá]/i,
  /\byour pension will be\b/i,
  /recibir[aá]s una pensi[oó]n de/i,
  /\byou will receive a pension of\b/i,
  /votre pension sera/i,
];

/** YYYY-MM, the month a contribution is for. */
export const isPeriod = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
export function nextPeriod(p: string): string {
  const [y, m] = p.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
