import { ITBIS_TREATMENTS, itbisOn, type ItbisTreatment, type Locale } from '@ufe/shared';
import type { RuleSet } from '@/lib/rules';

export { ITBIS_TREATMENTS };
export type { ItbisTreatment };

/** The ITBIS rates in force today, from the rule set; null when none may calculate. */
export interface ItbisRates {
  generalBp: number;
  reducedBp: number;
  ruleSetId: string;
}

export function currentItbisRates(sets: readonly RuleSet[]): ItbisRates | null {
  const set = sets.find((s) => s.domain === 'itbis' && s.standing === 'current' && !s.contained);
  if (!set) return null;
  return { generalBp: Number(set.values.generalRateBp), reducedBp: Number(set.values.reducedRateBp), ruleSetId: set.id };
}

/** What the form shows before the server posts it: the same arithmetic, at today's rates. */
export function previewItbis(netMinor: bigint, treatment: ItbisTreatment | '', rates: ItbisRates | null): bigint {
  if (!rates) return 0n;
  if (treatment === 'general') return itbisOn(netMinor, rates.generalBp);
  if (treatment === 'reduced') return itbisOn(netMinor, rates.reducedBp);
  return 0n;
}

export function ratePercent(bp: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === 'es' ? 'es-DO' : locale, { style: 'percent', maximumFractionDigits: 2 }).format(bp / 10000);
}
