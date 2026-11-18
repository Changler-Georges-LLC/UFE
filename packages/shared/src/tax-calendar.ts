/**
 * E17 / US-088: the obligations a tax profile carries and the statutory day each is due, read from the
 * `tax_deadlines` rule set. A due day that is not a working day moves to the next one, as the rule set
 * says; the preparatory date before it is the product's recommendation, never the law (FR-181).
 */
import type { TaxCategory } from './tax-profile';

export const TAX_OBLIGATIONS = ['ir3', 'f606', 'f607', 'it1', 'ir1', 'ir2'] as const;
export type TaxObligation = (typeof TAX_OBLIGATIONS)[number];

/** The rule row each obligation's deadline is read from. */
export const OBLIGATION_ROW: Record<TaxObligation, string> = {
  ir3: 'ir3DueDay',
  f606: 'formats606607DueDay',
  f607: 'formats606607DueDay',
  it1: 'it1DueDay',
  ir1: 'ir1DueOn',
  ir2: 'ir2DaysAfterClose',
};

export const MONTHLY_OBLIGATIONS = ['ir3', 'f606', 'f607', 'it1'] as const satisfies readonly TaxObligation[];

/** Working days before the statutory date that the product suggests having it ready. */
export const PREPARE_WORKING_DAYS = 3;

export interface ObligationFacts {
  category: TaxCategory;
  itbisRegistered: boolean;
  /** Whether anyone was on the payroll in the period. */
  hasEmployees: boolean;
}

/**
 * Which obligations a profile carries for a period. The RST's own obligations are not covered yet, so an
 * RST profile carries none here and says so; nothing is inferred beyond what the profile states.
 */
export function obligationsFor(facts: ObligationFacts, kind: 'monthly' | 'annual'): TaxObligation[] {
  const ordinary = facts.category === 'individual_ordinary' || facts.category === 'company_ordinary';
  if (!ordinary) return [];
  if (kind === 'annual') return [facts.category === 'individual_ordinary' ? 'ir1' : 'ir2'];
  return MONTHLY_OBLIGATIONS.filter((o) => (o === 'it1' ? facts.itbisRegistered : o === 'ir3' ? facts.hasEmployees : true));
}

function iso(y: number, m: number, d: number): string {
  return new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The last day of a period: `YYYY-MM` for a month, `YYYY` for a calendar year. */
export function periodEnd(period: string): string {
  if (period.length === 4) return `${period}-12-31`;
  const [y, m] = period.split('-').map(Number) as [number, number];
  return iso(y, m + 1, 0);
}

/**
 * The fiscal year that closes in `year`, for a business whose year starts in `startMonth`: its first
 * and last day. A year starting in January closes on 31 December.
 */
export function fiscalYearClosingIn(year: number, startMonth: number): { from: string; to: string } {
  const closeMonth = startMonth === 1 ? 13 : startMonth; // day 0 of the start month is the day before it
  return { from: addDays(iso(year - 1, closeMonth, 0), 1), to: iso(year, closeMonth, 0) };
}

/**
 * The statutory due date the rule set gives, before any move for a non-working day; null when the rule
 * set does not hold the row. Monthly obligations fall in the month after their period.
 */
export function statutoryDue(obligation: TaxObligation, period: string, values: Record<string, unknown>): string | null {
  const v = values[OBLIGATION_ROW[obligation]];
  if (obligation === 'ir1') {
    if (typeof v !== 'string' || !/^[0-9]{2}-[0-9]{2}$/.test(v)) return null;
    return `${Number(period.slice(0, 4)) + 1}-${v}`;
  }
  if (obligation === 'ir2') {
    if (typeof v !== 'number') return null;
    return addDays(period, v); // `period` is the day the fiscal year closed
  }
  if (typeof v !== 'number') return null;
  const [y, m] = period.split('-').map(Number) as [number, number];
  return iso(y, m + 1, v);
}
