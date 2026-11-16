import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COUNT_RESOLUTIONS, LOCALES, TRANSFER_STATES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@/lib/i18n';
import { LOCATION_ERRORS } from '@/lib/locations';

const WEB = join(__dirname, '..');

describe('FR-285–FR-287 locations', () => {
  it('every state, resolution and refusal has words, in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].locations;
      expect(Object.keys(t.states).sort()).toEqual([...TRANSFER_STATES].sort());
      expect(Object.keys(t.resolutions).sort()).toEqual([...COUNT_RESOLUTIONS].sort());
      expect(Object.keys(t.errors).sort()).toEqual([...LOCATION_ERRORS].sort());
      expect(t.main.length).toBeGreaterThan(2);
    }
  });

  it('AC-28.3: the page shows each location, what is in transit, and the total they sum to', () => {
    const page = readFileSync(join(WEB, 'app/ubicaciones/page.tsx'), 'utf8');
    expect(page).toContain('view.totals.byLocation.map');
    expect(page).toContain('t.inTransitLine');
    expect(page).toContain('format(t.totalAll, { value: money(view.totals.totalMinor) })');
  });
});
