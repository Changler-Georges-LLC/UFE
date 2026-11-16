import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CREDIT_BUREAUS, CREDIT_ITEM_KINDS, CREDIT_ITEM_STATUSES, DISPUTE_CLAIMS, DISPUTE_EVENT_KINDS, DISPUTE_OUTCOMES, DISPUTE_PARTIES, FORBIDDEN_CREDIT_TERMS, LOCALES } from '@ufe/shared';
import { DISPUTE_ERRORS } from '@/lib/credit';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@/lib/i18n';
import { NAV } from '@/lib/nav';

const WEB = join(__dirname, '..');
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (['node_modules', '.next', 'test'].includes(name)) return [];
    return statSync(path).isDirectory() ? walk(path) : /\.(tsx?|json)$/.test(path) ? [path] : [];
  });
}
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

describe('US-112 credit: recorded, explained, never scored', () => {
  it('FR-257, AC-25.3: no surface shows a credit score, an approval verdict or a lender recommendation — in any language, on any page', () => {
    for (const locale of LOCALES) for (const s of strings(MESSAGES[locale])) for (const p of FORBIDDEN_CREDIT_TERMS) expect(s, `${locale}: ${s}`).not.toMatch(p);
    for (const file of walk(WEB)) {
      // What a person can see — comments explaining the rule are not surfaces.
      const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      for (const p of FORBIDDEN_CREDIT_TERMS) expect(src, file).not.toMatch(p);
    }
  });

  it('FR-253, FR-254: every bureau, kind and status has its words, and the summary is labelled as the person’s own', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].credit;
      expect(Object.keys(t.bureaus)).toEqual([...CREDIT_BUREAUS]);
      expect(Object.keys(t.kinds)).toEqual([...CREDIT_ITEM_KINDS]);
      expect(Object.keys(t.statuses)).toEqual([...CREDIT_ITEM_STATUSES]);
      expect(t.learn.noScore.length).toBeGreaterThan(20);
    }
    const page = readFileSync(join(WEB, 'app/credito/page.tsx'), 'utf8');
    expect(page).toContain('label="user_recorded"');
    expect(page).toContain('kind="education"');
  });

  it('a credit report belongs to a person: the menu offers it in a personal space only', () => {
    const item = NAV.flatMap((g) => g.items).find((i) => i.key === 'credit')!;
    expect(item.when!({ id: 'x', kind: 'personal', role: 'owner' } as never)).toBe(true);
    expect(item.when!({ id: 'x', kind: 'household', role: 'owner' } as never)).toBe(false);
  });
});

describe('US-113 disputes as timelines', () => {
  it('FR-256: every claim, step, party and outcome has its words in every language — and silence is named', () => {
    for (const locale of LOCALES) {
      const d = MESSAGES[locale].credit.disputes;
      expect(Object.keys(d.claims)).toEqual([...DISPUTE_CLAIMS]);
      expect(Object.keys(d.kinds)).toEqual([...DISPUTE_EVENT_KINDS]);
      expect(Object.keys(d.parties)).toEqual([...DISPUTE_PARTIES]);
      expect(Object.keys(d.outcomes)).toEqual([...DISPUTE_OUTCOMES]);
      for (const k of DISPUTE_ERRORS) expect(d.errors[k].length).toBeGreaterThan(10);
      expect(d.overdue).toContain('{until}');
      expect(d.waitingUntil).toContain('{until}');
    }
  });
});
