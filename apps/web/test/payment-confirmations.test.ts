import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES, PAYMENT_CONFIRMATION_STATUSES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '@/lib/i18n';
import { CONFIRMATION_ERRORS } from '@/lib/obligations';

const WEB = join(__dirname, '..');
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (['node_modules', '.next', 'test'].includes(name)) return [];
    return statSync(path).isDirectory() ? walk(path) : /\.tsx?$/.test(path) ? [path] : [];
  });
}

describe('US-116 payment confirmations, recorded and never initiated', () => {
  it('AC-26.1: the web never asks to make, change, cancel or retry a payment — it only reads confirmations and records one', () => {
    const calls = walk(WEB).flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/[`'"](\/v1\/spaces\/\$\{\w+\}\/payment-confirmations[^`'"]*)[`'"]/g)].map((m) => m[1]!));
    expect(new Set(calls)).toEqual(new Set(['/v1/spaces/${spaceId}/payment-confirmations', '/v1/spaces/${spaceId}/payment-confirmations/${confirmation.id}/record']));
  });

  it('FR-269: only a confirmed payment is offered for recording; every other status says plainly that it is not paid', () => {
    const page = readFileSync(join(WEB, 'app/compromisos/page.tsx'), 'utf8');
    expect(page).toMatch(/p\.status === 'confirmed' && !p\.recorded && \(\s*<RecordConfirmation/);
    expect(page).toMatch(/format\(p\.status === 'confirmed' \? c\.paidOn : c\.dated/);
    expect(page).toMatch(/p\.label === 'provider_verified' \? <span className="tag tag-green">\{c\.verified\}/);
    const notPaid = { es: /no se anota como pagado/i, en: /not recorded as paid/i, fr: /pas enregistré comme payé/i } as const;
    for (const locale of LOCALES) {
      const c = MESSAGES[locale].obligations.confirmations;
      for (const s of PAYMENT_CONFIRMATION_STATUSES) expect(c.status[s], `${locale} ${s}`).toBeTruthy();
      for (const s of ['pending', 'failed', 'reversed'] as const) expect(c.statusText[s], `${locale} ${s}`).toMatch(notPaid[locale]);
      for (const e of CONFIRMATION_ERRORS) expect(c.errors[e], `${locale} ${e}`).toBeTruthy();
      expect(MESSAGES[locale].connections.scopes.payment_confirmations.reads).toBeTruthy();
      expect(MESSAGES[locale].connections.consent.testModePaymentsText).toBeTruthy();
    }
  });
});
