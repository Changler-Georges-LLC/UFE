import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACCRUAL_KINDS, ACCRUAL_STATES, LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { ACCRUAL_ERRORS } from '@/lib/accruals';
import { MESSAGES } from '@/lib/i18n';

const WEB = join(__dirname, '..');

describe('US-119 accruals and deferrals', () => {
  it('every kind, state and refusal has words, in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].accruals;
      expect(Object.keys(t.kinds).sort()).toEqual([...ACCRUAL_KINDS].sort());
      expect(Object.keys(t.kindHelp).sort()).toEqual([...ACCRUAL_KINDS].sort());
      expect(Object.keys(t.states).sort()).toEqual([...ACCRUAL_STATES].sort());
      expect(Object.keys(t.errors).sort()).toEqual([...ACCRUAL_ERRORS].sort());
      for (const k of ['prepaid_expenses', 'accrued_liabilities', 'deferred_income'] as const) expect(MESSAGES[locale].accountNames[k].length).toBeGreaterThan(3);
      expect(MESSAGES[locale].rollover.groups.prepaid.length).toBeGreaterThan(3);
    }
  });

  it('AC-27.6: a difference is shown with estimate and actual, flagged until explained, and counted at the top', () => {
    const page = readFileSync(join(WEB, 'app/devengos/page.tsx'), 'utf8');
    expect(page).toContain('format(t.difference, { estimate: amount(i.amountMinor), actual: amount(i.settlement.actualMinor), difference: signed(i.difference.minor) })');
    expect(page).toContain("i.difference.note ? 'hint-text' : 'person-name budget-over'");
    expect(page).toContain('format(t.unexplained');
    expect(page).toContain('unexplained === 1 ? t.unexplainedOne');
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].accruals;
      expect(t.difference).toMatch(/\{estimate\}.*\{actual\}.*\{difference\}/);
      expect(t.reversal).toMatch(/\{amount\}.*\{date\}/);
    }
  });
});
