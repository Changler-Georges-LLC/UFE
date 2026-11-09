import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CLAIM_STATUSES, FORBIDDEN_INSURANCE_TERMS, LOCALES, POLICY_KINDS, POLICY_STATES, PREMIUM_CADENCES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@/lib/i18n';
import { INSURANCE_ERRORS } from '@/lib/insurance';

const WEB = join(__dirname, '..');
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (['node_modules', '.next', 'test'].includes(name)) return [];
    return statSync(path).isDirectory() ? walk(path) : /\.(tsx?|json)$/.test(path) ? [path] : [];
  });
}
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);

describe('US-114 insurance: organised, attributed, never interpreted', () => {
  it('FR-260: no surface estimates a payout or interprets an exclusion — in any language, on any page', () => {
    for (const locale of LOCALES) for (const s of strings(MESSAGES[locale])) for (const p of FORBIDDEN_INSURANCE_TERMS) expect(s, `${locale}: ${s}`).not.toMatch(p);
    for (const file of walk(WEB)) {
      const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      for (const p of FORBIDDEN_INSURANCE_TERMS) expect(src, file).not.toMatch(p);
    }
  });

  it('FR-259, AC-25.4: a claim is shown in two lanes — the insurer’s and the person’s — and never as one blended status', () => {
    const page = readFileSync(join(WEB, 'app/seguros/page.tsx'), 'utf8');
    expect(page).toContain('data-source="insurer"');
    expect(page).toContain('data-source="user"');
    expect(page).not.toMatch(/c\.status\b/);
    for (const locale of LOCALES) {
      const c = MESSAGES[locale].insurance.claims;
      expect(c.byInsurer).not.toBe(c.byUser);
    }
  });

  it('every kind, state, cadence, status and error has its words, in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].insurance;
      expect(Object.keys(t.kinds)).toEqual([...POLICY_KINDS]);
      expect(Object.keys(t.states)).toEqual([...POLICY_STATES]);
      expect(Object.keys(t.cadences)).toEqual([...PREMIUM_CADENCES]);
      expect(Object.keys(t.statuses)).toEqual([...CLAIM_STATUSES]);
      for (const k of INSURANCE_ERRORS) expect(t.errors[k].length).toBeGreaterThan(10);
      expect(MESSAGES[locale].notifications.kinds.policy_renewing.changed).toContain('{when}');
    }
  });
});
