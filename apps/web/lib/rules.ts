import { type CalculableDomain, type FigureStanding, type IncidentStep, type IsrBracket, type Locale, type RuleFigureInputs, RULE_DOMAIN_KEYS, type RuleDomain, type RuleSetStatus, type RuleStanding, type SourceConfidence } from '@ufe/shared';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';

export { CALCULABLE_DOMAINS, RULE_DOMAINS, RULE_RESULT_KEYS } from '@ufe/shared';

/** US-101: a rule set as GET /v1/rule-sets gives it. */
export interface RuleSet {
  id: string;
  domain: RuleDomain;
  version: number;
  title: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  values: Record<string, unknown>;
  limitations: string;
  status: RuleSetStatus;
  standing: RuleStanding;
  reviewer: { name: string; credential: string; reviewedOn: string } | null;
  reviews: { id: string; reviewerName: string; reviewerCredential: string; scope: string; factKeys: string[]; reviewedOn: string; reviewDueOn: string; complete: boolean }[];
  unsignedFacts: string[];
  reviewDueOn: string;
  activatedAt: string | null;
  supersededBy: string | null;
  withdrawn: { at: string; reason: string } | null;
  sources: { id: string; factKey: string; fact: string; authority: string; documentRef: string; url: string | null; retrievedOn: string; confidence: SourceConfidence; reviewerName: string | null }[];
  /** US-103: suspended from new figures while a defect is handled. */
  contained: boolean;
  incidents: RuleIncident[];
}

/** US-103 / FR-224: a defect and how the remediation protocol handled it. */
export interface RuleIncident {
  id: string;
  defect: string;
  openedAt: string;
  step: IncidentStep;
  closed: boolean;
  containing: boolean;
  assessed: { at: string; assessment: string; confirmed: boolean; affectedFigures: number; affectedSpaces: number } | null;
  notified: { at: string; people: number } | null;
  corrected: { at: string; correctionSetId: string; figures: number } | null;
  reviewed: { at: string; review: string } | null;
  late: ('assessed' | 'notified' | 'corrected')[];
}

interface FigureLink {
  id: string;
  result: Record<string, string>;
  difference: Record<string, string>;
  defect: string;
  at: string;
  ruleSet: { id: string; version: number };
}

/** US-103: a figure as GET /v1/spaces/:id/rule-figures gives it. */
export interface RuleFigure {
  id: string;
  domain: CalculableDomain;
  day: string;
  inputs: RuleFigureInputs;
  result: Record<string, string>;
  createdAt: string;
  standing: FigureStanding;
  ruleSet: { id: string; version: number; title: string; signed: boolean };
  correctedBy: FigureLink | null;
  corrects: FigureLink | null;
}

/** Only a current figure is green; one held back or out of date is orange. */
export const FIGURE_STANDING_CLASS: Record<FigureStanding, string> = {
  current: 'tag-green',
  stale: 'tag-orange',
  contained: 'tag-orange',
  corrected: 'tag-orange',
  historical: '',
};

/** A difference in minor units, signed: +RD$10.00 or −RD$2,000.00. */
export function signedMinor(minor: string, locale: Locale): string {
  const negative = minor.startsWith('-');
  const abs = negative ? minor.slice(1) : minor;
  return `${negative ? '−' : abs === '0' ? '' : '+'}${formatMinor(abs, 'DOP', locale)}`;
}

export function dayFormatter(locale: Locale): (iso: string) => string {
  const f = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (iso) => f.format(new Date(`${iso}T00:00:00Z`));
}

// 7.10 %, not 7.1 %: a rate keeps both decimals unless it is whole.
export const percent = (bp: number, locale: Locale) => new Intl.NumberFormat(locale === 'es' ? 'es-DO' : locale, { style: 'percent', minimumFractionDigits: bp % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 }).format(bp / 10000);

/** One figure of a rule set, said in words: a rate as a percentage, money as money, a scale as its brackets. */
export function figureText(key: string, value: unknown, m: Messages['rules'], locale: Locale): string {
  const money = (minor: string) => formatMinor(minor, 'DOP', locale);
  if (value === null) return m.noCap;
  if (key === 'brackets' && Array.isArray(value)) {
    return (value as IsrBracket[]).map((b) => format(b.baseMinor === '0' ? m.bracketFirst : m.bracket, { rate: percent(b.rateBp, locale), over: money(b.overMinor), base: money(b.baseMinor) })).join(' · ');
  }
  if (key.endsWith('Bp') && typeof value === 'number') return percent(value, locale);
  if (key.endsWith('Minor') && typeof value === 'string') return money(value);
  if (key.endsWith('Multiple') || key.endsWith('MinimumWages')) return format(m.timesMinimumWage, { n: String(value) });
  if (key === 'payBy' && typeof value === 'string') {
    const [month, day] = value.split('-');
    return new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`2026-${month}-${day}T00:00:00Z`));
  }
  if (key === 'monthlyMethod' && typeof value === 'string') return m.methods[value as keyof typeof m.methods] ?? value;
  if (key.endsWith('DueDay') && typeof value === 'number') return format(m.dueDay, { n: String(value) });
  if (key === 'ir1DueOn' && typeof value === 'string') {
    const [month, day] = value.split('-');
    const date = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`2026-${month}-${day}T00:00:00Z`));
    return format(m.dueOnNextYear, { date });
  }
  if (key === 'ir2DaysAfterClose' && typeof value === 'number') return format(m.daysAfterClose, { n: String(value) });
  if (typeof value === 'string' && value in m.applies) return m.applies[value as keyof typeof m.applies];
  return String(value);
}

/** The tag colour for each standing: only a current set is green. */
export const STANDING_CLASS: Record<RuleStanding, string> = {
  current: 'tag-green',
  review_due: 'tag-orange',
  superseded: '',
  withdrawn: 'tag-orange',
  draft: '',
};

/** A domain's figures in the order its definition lists them, not the order the database returns them. */
export function keyOrder(domain: RuleDomain): (a: string, b: string) => number {
  const order = RULE_DOMAIN_KEYS[domain];
  const at = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length);
  return (a, b) => at(a) - at(b);
}
