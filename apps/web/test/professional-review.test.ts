import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@/lib/i18n';
import { may, recentMonths, REVIEW_ERRORS } from '@/lib/review';

const WEB = join(__dirname, '..');

describe('US-131 review that stays review', () => {
  it('FR-307: the page offers raising to reviewers, answering to whoever keeps the books, closing to no professional', () => {
    expect(may('raise', 'professional')).toBe(true);
    expect(may('prepare', 'professional')).toBe(true);
    expect(may('answer', 'professional')).toBe(false);
    expect(may('close', 'professional')).toBe(false);
    expect(may('raise', 'viewer')).toBe(false);
    const page = readFileSync(join(WEB, 'app/revision/page.tsx'), 'utf8');
    expect(page).toContain("may('close', space.role)");
    expect(page).not.toContain('/periods/closes');
  });

  it('FR-308: the clients page shows counts per client and never an amount', () => {
    const page = readFileSync(join(WEB, 'app/mis-clientes/page.tsx'), 'utf8');
    expect(page).not.toMatch(/formatMinor|Minor\b/);
    expect(page).toContain('clients.map');
  });

  it('every refusal has words, and a reviewer’s notice reads in every language', () => {
    for (const locale of LOCALES) {
      const m = MESSAGES[locale];
      expect(Object.keys(m.review.errors).sort()).toEqual([...REVIEW_ERRORS].sort());
      expect(m.notifications.kinds.review_raised.changed).toContain('{email}');
    }
  });

  it('months offered for preparing are the last complete ones', () => {
    expect(recentMonths('2026-11-14', 3)).toEqual(['2026-10', '2026-09', '2026-08']);
    expect(recentMonths('2026-01-02', 2)).toEqual(['2025-12', '2025-11']);
  });
});
