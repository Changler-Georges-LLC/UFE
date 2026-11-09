import type { GapAnswer, RetirementSource } from '@ufe/shared';

/** E25 / US-115: GET /v1/spaces/:id/retirement. */
export interface RetirementOverview {
  contributions: { id: string; period: string; employer: string; currency: string; amountMinor: string; salaryMinor: string | null; source: RetirementSource; statementOn: string | null }[];
  balances: { id: string; fund: string; asOf: string; currency: string; balanceMinor: string; source: RetirementSource; statementOn: string | null }[];
  /** FR-262: questions, never findings. */
  gaps: { kind: 'question'; from: string; to: string; months: number; answers: { period: string; answer: GapAnswer; note: string | null }[]; answered: boolean }[];
}

export interface Projection {
  assumptions: { startBalanceMinor: string; balanceAsOf: string | null; monthlyContributionMinor: string; annualReturnBp: number; years: number; currency: string };
  estimatedBalanceMinor: string;
  contributedMinor: string;
  label: 'estimated';
}

export const RETIREMENT_ERRORS = ['statement_date_required', 'period_future', 'date_future', 'no_gap'] as const;

export async function retirementError(res: Response | null, t: { errors: Record<(typeof RETIREMENT_ERRORS)[number] | 'generic', string> }): Promise<string> {
  const code = res ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
  const known = RETIREMENT_ERRORS.find((k) => k === code);
  return known ? t.errors[known] : t.errors.generic;
}

/** "marzo de 2026", in the reader's language. */
export function monthName(period: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${period}-15T12:00:00Z`));
}
