import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { CONSOLIDATION_ERRORS } from '@/lib/consolidation';
import { MESSAGES } from '@/lib/i18n';

const WEB = join(__dirname, '..');

describe('US-124 consolidation', () => {
  it('every refusal has words, and eliminations are said never to enter the books, in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].consolidation;
      expect(Object.keys(t.errors).sort()).toEqual([...CONSOLIDATION_ERRORS].sort());
      expect(t.memberRow).toMatch(/\{rate\}.*\{source\}/);
    }
    expect(MESSAGES.es.consolidation.lead).toMatch(/nunca entran en sus libros/);
    expect(MESSAGES.en.consolidation.lead).toMatch(/never enter their books/);
  });

  it('AC-28.4: every line and every total opens into each business and the eliminations', () => {
    const page = readFileSync(join(WEB, 'app/consolidado/page.tsx'), 'utf8');
    expect(page).toContain('breakdown(r.byEntity, r.eliminationsMinor, r.consolidatedMinor)');
    expect(page).toContain('breakdown(total.byEntity, total.eliminationsMinor, total.consolidatedMinor)');
    expect(page).toContain('t.eliminationsPart');
  });
});
