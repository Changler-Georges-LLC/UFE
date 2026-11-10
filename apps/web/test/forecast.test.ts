import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ASSUMPTION_FLAGS, ASSUMPTION_KINDS, FORBIDDEN_RECOMMENDATION_TERMS, LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { canRender, linePoints, withOverride } from '@/lib/forecast';
import { MESSAGES } from '@/lib/i18n';

const WEB = join(__dirname, '..');

describe('E29 / US-125 a forecast beside its baseline', () => {
  it('AC-29.2, FR-292: a projection without its baseline is refused by the one gate every surface uses', () => {
    expect(canRender({ baseline: null, projection: { series: ['1'] } })).toBe(false);
    expect(canRender({ baseline: null, projection: null })).toBe(false);
    expect(canRender({ baseline: { method: 'mean_monthly_change', monthsUsed: ['2026-10'], monthlyChangeMinor: '1', series: ['1', '2'] }, projection: { series: ['1'] } })).toBe(false);
    expect(canRender({ baseline: { method: 'mean_monthly_change', monthsUsed: ['2026-10'], monthlyChangeMinor: '1', series: ['1'] }, projection: { series: ['2'] } })).toBe(true);
    const view = readFileSync(join(WEB, 'components/ProjectionView.tsx'), 'utf8');
    expect(view.indexOf('if (!canRender(forecast))')).toBeLessThan(view.indexOf('<svg'));
    // AC-29.1: when drawn, both series are drawn.
    expect(view).toContain('linePoints(baseline.series');
    expect(view).toContain('linePoints(projection.series');
  });

  it('AC-29.5, FR-297: no projection surface recommends anything, in any language', () => {
    for (const locale of LOCALES) {
      const text = JSON.stringify(MESSAGES[locale].forecast);
      for (const p of FORBIDDEN_RECOMMENDATION_TERMS) expect(text, `${locale} ${p}`).not.toMatch(p);
    }
    const files = ['app/pronostico/page.tsx', 'components/ProjectionView.tsx', 'lib/forecast.ts'];
    for (const f of files) {
      const src = readFileSync(join(WEB, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      for (const p of FORBIDDEN_RECOMMENDATION_TERMS) expect(src, f).not.toMatch(p);
    }
  });

  it('every kind and flag has words, in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].forecast;
      expect(Object.keys(t.kinds).sort()).toEqual([...ASSUMPTION_KINDS].sort());
      expect(Object.keys(t.flags).sort()).toEqual([...ASSUMPTION_FLAGS].sort());
    }
  });

  it('a change to one input keeps every other choice in the address', () => {
    const url = withOverride({ months: 6, exclude: ['usual_out'], scale: { 'receivable:none': 50 } }, 'obligation:abc', { exclude: true });
    const q = new URL(`http://x${url}`).searchParams;
    expect(q.get('meses')).toBe('6');
    expect(q.get('excluir')!.split(',').sort()).toEqual(['obligation:abc', 'usual_out']);
    expect(q.get('ajustar')).toBe('receivable:none=50');
    expect(linePoints(['0', '100'], 0n, 100n, 10, 10)).toBe('0,10 10,0');
  });

  it('FR-298: a withdrawn forecast is said once and not drawn — only the baseline is', () => {
    const view = readFileSync(join(WEB, 'components/ProjectionView.tsx'), 'utf8');
    expect(view).toContain('forecast.baseline ? <BaselineView');
    const page = readFileSync(join(WEB, 'app/pronostico/page.tsx'), 'utf8');
    expect(page).toContain("forecast.evaluation.verdict === 'withdrawn'");
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].forecast;
      expect(Object.keys(t.withdrawn).sort()).toEqual(['does_not_beat_baseline', 'untested']);
      expect(t.trackRow).toMatch(/\{actual\}.*\{baseline\}.*\{forecast\}/);
    }
  });
});


describe('US-127 scenarios on the web', () => {
  it('AC-29.5: scenario words recommend nothing; every refusal has words', async () => {
    const { SCENARIO_ERRORS } = await import('@/lib/scenarios');
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].scenarios;
      for (const p of FORBIDDEN_RECOMMENDATION_TERMS) expect(JSON.stringify(t), `${locale} ${p}`).not.toMatch(p);
      expect(Object.keys(t.errors).sort()).toEqual([...SCENARIO_ERRORS].sort());
      expect(t.row).toMatch(/\{scenario\}.*\{baseline\}/);
    }
    const page = readFileSync(join(WEB, 'app/escenarios/page.tsx'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const p of FORBIDDEN_RECOMMENDATION_TERMS) expect(page).not.toMatch(p);
  });
});
