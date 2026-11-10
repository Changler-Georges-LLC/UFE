import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { COMBINED_ERRORS } from '@/lib/combined';
import { MESSAGES } from '@/lib/i18n';

const WEB = join(__dirname, '..');

describe('US-128 household and business together', () => {
  it('FR-300: three figures on the page, the combined one shown as their sum — never one number alone', () => {
    const page = readFileSync(join(WEB, 'app/hogar-y-negocio/page.tsx'), 'utf8');
    expect(page).toContain("sideCard('household', v.household)");
    expect(page).toContain("sideCard('business', v.business)");
    expect(page).toContain('t.eliminationsTitle');
    expect(page).toContain('format(t.combinedHow');
  });

  it('every refusal has words, and the page says no money moves between them, in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].combined;
      expect(Object.keys(t.errors).sort()).toEqual([...COMBINED_ERRORS].sort());
      expect(t.noTransfers.length).toBeGreaterThan(30);
    }
  });
});
