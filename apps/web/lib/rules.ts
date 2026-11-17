import { type IsrBracket, type Locale, RULE_DOMAIN_KEYS, type RuleDomain, type RuleSetStatus, type RuleStanding, type SourceConfidence } from '@ufe/shared';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';

export { RULE_DOMAINS } from '@ufe/shared';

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
}

export function dayFormatter(locale: Locale): (iso: string) => string {
  const f = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (iso) => f.format(new Date(`${iso}T00:00:00Z`));
}

// 7.10 %, not 7.1 %: a rate keeps both decimals unless it is whole.
const percent = (bp: number, locale: Locale) => new Intl.NumberFormat(locale === 'es' ? 'es-DO' : locale, { style: 'percent', minimumFractionDigits: bp % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 }).format(bp / 10000);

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
