import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FORBIDDEN_RETIREMENT_TERMS, GAP_ANSWERS, LOCALES, RETIREMENT_SOURCES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@/lib/i18n';
import { monthName, RETIREMENT_ERRORS } from '@/lib/retirement';

const WEB = join(__dirname, '..');
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (['node_modules', '.next', 'test'].includes(name)) return [];
    return statSync(path).isDirectory() ? walk(path) : /\.(tsx?|json)$/.test(path) ? [path] : [];
  });
}
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);

describe('US-115 contributions, gaps and a projection', () => {
  it('FR-263: nothing anywhere asserts an entitlement or a pension amount — in any language, on any page', () => {
    for (const locale of LOCALES) for (const s of strings(MESSAGES[locale])) for (const p of FORBIDDEN_RETIREMENT_TERMS) expect(s, `${locale}: ${s}`).not.toMatch(p);
    for (const file of walk(WEB)) {
      const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      for (const p of FORBIDDEN_RETIREMENT_TERMS) expect(src, file).not.toMatch(p);
    }
  });

  it('AC-25.5: the projection is an estimate, its assumptions stated in the same unit as the figure', () => {
    const panel = readFileSync(join(WEB, 'components/ProjectionPanel.tsx'), 'utf8');
    expect(panel).toMatch(/<Estimate label=\{p\.label\} basis=\{basis\}>/);
    for (const locale of LOCALES) {
      const b = MESSAGES[locale].retirement.projection.basis;
      for (const k of ['{start}', '{monthly}', '{years}', '{pct}', '{contributed}']) expect(b, `${locale} ${k}`).toContain(k);
    }
  });

  it('AC-25.6, FR-261: a gap is a question naming its months; every source, answer and error has its words', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].retirement;
      expect(t.gaps.questionOne).toContain('{month}');
      expect(t.gaps.questionRange).toMatch(/\{from\}.*\{to\}/);
      expect(t.gaps.questionOne.trim().endsWith('.')).toBe(true);
      expect(t.gaps.questionOne).toMatch(/[?？]/);
      expect(Object.keys(t.sources)).toEqual([...RETIREMENT_SOURCES]);
      expect(Object.keys(t.answers)).toEqual([...GAP_ANSWERS]);
      for (const k of RETIREMENT_ERRORS) expect(t.errors[k].length).toBeGreaterThan(10);
    }
    expect(monthName('2026-03', 'es')).toBe('marzo de 2026');
    expect(monthName('2026-03', 'en')).toBe('March 2026');
  });
});
