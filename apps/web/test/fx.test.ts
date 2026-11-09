import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { carriedRate, FX_ERRORS } from '@/lib/fx';
import { MESSAGES } from '@/lib/i18n';

const WEB = join(__dirname, '..');

describe('US-120 foreign currency and revaluation', () => {
  it('every refusal has words, in every language — the non-monetary one naming what is never revalued', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].fx;
      expect(Object.keys(t.errors).sort()).toEqual([...FX_ERRORS].sort());
      expect(t.errors.non_monetary_item.length).toBeGreaterThan(40);
      expect(t.historyRow).toMatch(/\{month\}.*\{currency\}.*\{rate\}.*\{version\}/);
      expect(MESSAGES[locale].accountNames.fx_differences.length).toBeGreaterThan(3);
      expect(MESSAGES[locale].entryPage.fx).toMatch(/\{currency\}.*\{rate\}.*\{source\}/);
    }
  });

  it('AC-02.8: an entry shows its transaction currency, rate and source, and each foreign line its own amount', () => {
    const page = readFileSync(join(WEB, 'app/libro/asientos/[entryId]/page.tsx'), 'utf8');
    expect(page).toContain('format(t.fx, { currency: entry.fx.currency, rate: entry.fx.rate, source: entry.fx.rateSource })');
    expect(page).toContain('formatMinor(l.foreignAmountMinor, entry.fx.currency, locale)');
  });

  it('the rate a balance is carried at is worked out exactly, never with floats', () => {
    expect(carriedRate('8810000', '150000')).toBe('58.7333');
    expect(carriedRate('9000000', '150000')).toBe('60.0000');
    expect(carriedRate('1', '0')).toBeNull();
  });
});
