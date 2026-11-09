import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMITMENT_STATES, DIMENSION_KINDS, LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { DIMENSION_ERRORS } from '@/lib/dimensions';
import { MESSAGES } from '@/lib/i18n';

const WEB = join(__dirname, '..');

describe('US-121 cost centres and projects', () => {
  it('every kind, state and refusal has words, in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].dimensions;
      expect(Object.keys(t.kinds).sort()).toEqual([...DIMENSION_KINDS].sort());
      expect(Object.keys(t.kindOne).sort()).toEqual([...DIMENSION_KINDS].sort());
      expect(Object.keys(t.commitments.states).sort()).toEqual([...COMMITMENT_STATES].sort());
      expect(Object.keys(t.errors).sort()).toEqual([...DIMENSION_ERRORS].sort());
      expect(t.budgetLine).toMatch(/\{budget\}.*\{committed\}.*\{remaining\}/);
    }
  });

  it('FR-280: commitments are said to be neither debts nor entries, in every language', () => {
    expect(MESSAGES.es.dimensions.commitments.lead).toMatch(/no son deudas/);
    expect(MESSAGES.en.dimensions.commitments.lead).toMatch(/not debts/);
    expect(MESSAGES.fr.dimensions.commitments.lead).toMatch(/pas des dettes/);
  });

  it('FR-279: the report keeps the unassigned row and its totals, and any entry can be classified from its page', () => {
    const page = readFileSync(join(WEB, 'app/centros-de-costo/page.tsx'), 'utf8');
    expect(page).toContain('t.untaggedHelp');
    expect(page).toContain('format(t.totals');
    const entry = readFileSync(join(WEB, 'app/libro/asientos/[entryId]/page.tsx'), 'utf8');
    expect(entry).toContain('<EntryDimensions');
  });
});
