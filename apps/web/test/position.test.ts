import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@/lib/i18n';
import { POSITION_SECTIONS, sinceParam } from '@/lib/position';

const WEB = join(__dirname, '..');
const page = readFileSync(join(WEB, 'app/mi-situacion/page.tsx'), 'utf8');

/** Every string in a message block, however deep. */
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);

describe('US-129 the complete position', () => {
  it('FR-302 / FR-304: all five sections, in order, every time — a missing one shown as missing with where to record it', () => {
    expect(POSITION_SECTIONS).toEqual(['liquidity', 'netWorth', 'protection', 'resilience', 'longTerm']);
    expect(page).toContain('POSITION_SECTIONS.map((key) => section(key, bodies[key]))');
    expect(page).toContain("s.status === 'missing'");
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].position;
      expect(Object.keys(t.sections)).toEqual([...POSITION_SECTIONS]);
      expect(Object.keys(t.recordAt)).toEqual([...POSITION_SECTIONS]);
      expect(Object.keys(t.missing).sort()).toEqual(['no_commitments', 'no_money_recorded', 'none_recorded', 'nothing_recorded']);
    }
  });

  it('FR-305: resilience shows its computation — reserves, a month of commitments, the months', () => {
    for (const locale of LOCALES) {
      const c = MESSAGES[locale].position.computation;
      for (const part of ['{reserves}', '{monthly}', '{months}']) expect(c).toContain(part);
    }
  });

  it('AC-30.4: unvalued assets are listed on the page, not dropped', () => {
    expect(page).toContain('n.unvalued.map');
  });

  it('AC-30.3 / FR-303: no score, rank or benchmark in any language', () => {
    for (const locale of LOCALES) {
      for (const s of strings(MESSAGES[locale].position)) {
        expect(s).not.toMatch(/score|rank|benchmark|percentil|puntaje|puntuaci|calificaci|clasificaci|promedio|average|moyenne|classement|notation|grade|rating|otros usuarios|other users|autres utilisateurs/i);
      }
    }
    expect(page).not.toMatch(/score|rank|benchmark/i);
  });

  it('takes a comparison day only when it is a real date', () => {
    expect(sinceParam('2026-08-14')).toBe('2026-08-14');
    expect(sinceParam('ayer')).toBeNull();
    expect(sinceParam(['2026-08-14'])).toBeNull();
  });
});
