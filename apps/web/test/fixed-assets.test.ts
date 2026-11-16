import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEPRECIATION_METHODS, LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { FIXED_ASSET_ERRORS, lastEndedMonth, monthLabel } from '@/lib/fixed-assets';
import { MESSAGES } from '@/lib/i18n';

const WEB = join(__dirname, '..');

describe('US-118 the asset register', () => {
  it('every method, refusal and register account has words, in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].fixedAssets;
      expect(Object.keys(t.methods).sort()).toEqual([...DEPRECIATION_METHODS].sort());
      expect(Object.keys(t.errors).sort()).toEqual([...FIXED_ASSET_ERRORS].sort());
      expect(t.errors.useful_life_too_short).toContain('{months}');
      expect(t.errors.depreciation_behind).toContain('{month}');
      for (const k of ['fixed_assets', 'accumulated_depreciation', 'depreciation_expense', 'impairment_loss', 'disposal_gain', 'disposal_loss'] as const) {
        expect(MESSAGES[locale].accountNames[k].length, `${locale} ${k}`).toBeGreaterThan(3);
      }
      expect(MESSAGES[locale].rollover.groups.fixed_assets.length).toBeGreaterThan(3);
    }
  });

  it('AC-27.1: the schedule names its policy version on the page and on every month', () => {
    const page = readFileSync(join(WEB, 'app/activos-fijos/[assetId]/page.tsx'), 'utf8');
    expect(page).toContain('version: String(asset.schedule.policyVersion)');
    expect(page).toContain('version: String(r.policyVersion)');
    for (const locale of LOCALES) expect(MESSAGES[locale].fixedAssets.detail.rowLine).toContain('{version}');
    for (const locale of LOCALES) expect(MESSAGES[locale].fixedAssets.detail.scheduleNames).toMatch(/\{version\}.*\{posted\}/);
  });

  it('FR-273, FR-274: a disposal says gain or loss, and an impairment is labelled the owner’s judgement with their words', () => {
    const page = readFileSync(join(WEB, 'app/activos-fijos/[assetId]/page.tsx'), 'utf8');
    expect(page).toMatch(/t\.dispose\.gain[\s\S]*t\.dispose\.loss[\s\S]*t\.dispose\.even/);
    expect(page).toContain('t.impair.label');
    expect(page).toContain('{i.basis}');
    expect(MESSAGES.es.fixedAssets.impair.label).toBe('Juicio del dueño');
  });

  it('depreciation is offered only for months that have ended', () => {
    expect(lastEndedMonth('2026-11-14')).toBe('2026-10');
    expect(lastEndedMonth('2027-01-02')).toBe('2026-12');
    expect(monthLabel('2026-10', 'es')).toBe('octubre de 2026');
  });
});
