import { LANDED_COST_BASES, LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@/lib/i18n';
import { LANDED_COST_ERRORS, previewShares, quantityMilli } from '@/lib/landed-cost';

describe('US-123 landed costs', () => {
  it('AC-28.2: the preview splits RD$18,000 over RD$100,000 by value exactly, as the server will', () => {
    const shares = previewShares(1800000n, [3000000n, 3000000n, 4000000n]);
    expect(shares).toEqual([540000n, 540000n, 720000n]);
    expect(previewShares(10000n, [1n, 1n, 1n])).toEqual([3334n, 3333n, 3333n]);
    expect(previewShares(10000n, [1n, 1n, 1n]).reduce((s, v) => s + v, 0n)).toBe(10000n);
    expect(quantityMilli('2.5')).toBe(2500n);
  });

  it('every basis and refusal has words, in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].landedCost;
      expect(Object.keys(t.bases).sort()).toEqual([...LANDED_COST_BASES].sort());
      expect(Object.keys(t.errors).sort()).toEqual([...LANDED_COST_ERRORS].sort());
      expect(t.form.preview).toContain('{total}');
    }
  });
});
