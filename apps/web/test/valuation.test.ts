import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES, VALUATION_METHODS } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@/lib/i18n';
import { VALUATION_ERRORS } from '@/lib/valuation';

const WEB = join(__dirname, '..');

describe('US-122 valuation methods', () => {
  it('every method and refusal has words, in every language; LIFO is never offered', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].valuation;
      expect(Object.keys(t.methods).sort()).toEqual([...VALUATION_METHODS].sort());
      expect(Object.keys(t.errors).sort()).toEqual([...VALUATION_ERRORS].sort());
      expect(Object.keys(MESSAGES[locale].inventory.methods).sort()).toEqual([...VALUATION_METHODS, 'mixed'].sort());
      expect(t.current).toMatch(/\{method\}.*\{date\}.*\{reviewer\}/);
      expect(JSON.stringify(t)).not.toMatch(/LIFO|UEPS/);
    }
  });

  it('AC-28.1 / FR-282: every value on screen names its method and the date of its costs', () => {
    for (const locale of LOCALES) expect(MESSAGES[locale].inventory.method).toMatch(/\{method\}.*\{date\}/);
    const inventory = readFileSync(join(WEB, 'app/inventario/page.tsx'), 'utf8');
    expect(inventory).toContain('format(t.method, { method: t.methods[stock.method], date: day(stock.costsAsOf) })');
    const page = readFileSync(join(WEB, 'app/valuacion/page.tsx'), 'utf8');
    expect(page).toContain('format(t.book, { amount: money(c.bookMinor) })');
    expect(page).toContain('format(t.costsAsOf, { date: day(c.costsAsOf) })');
  });

  it('US-122: the consequence is shown before the method is adopted', () => {
    const form = readFileSync(join(WEB, 'components/ValuationForms.tsx'), 'utf8');
    expect(form.indexOf('m.form.preview')).toBeLessThan(form.indexOf('m.form.submit'));
  });
});
