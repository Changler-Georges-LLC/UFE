import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { accessLine, type AccessLogEntry } from '@/lib/access-log';
import { MESSAGES } from '@/lib/i18n';

const WEB = join(__dirname, '..');
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
const entry = (p: Partial<AccessLogEntry>): AccessLogEntry => ({ id: '1', at: '2026-11-14T00:00:00Z', who: null, targetKind: 'seat', targetId: '2', action: 'request', outcome: 'expired', seatExpiresAt: null, ...p });

describe('US-130 professional seats', () => {
  it('FR-311: the word for an accountant never appears in onboarding, in any language', () => {
    const pages = ['app/bienvenida/page.tsx', 'app/registro/page.tsx'].map((p) => readFileSync(join(WEB, p), 'utf8')).join('\n');
    for (const locale of LOCALES) {
      const words = [...strings(MESSAGES[locale].onboarding), pages].join('\n');
      expect(words).not.toMatch(/contador|contable|accountant|comptable|profesional|professional|professionnel/i);
    }
  });

  it('FR-306: every seat event and refusal has its own sentence in the access log', () => {
    expect(accessLine(entry({ outcome: 'granted' }))).toBe('granted');
    expect(accessLine(entry({ outcome: 'expired' }))).toBe('expired');
    expect(accessLine(entry({ targetKind: 'account', outcome: 'refused' }))).toBe('refused_account');
    expect(accessLine(entry({ targetKind: 'space', outcome: 'refused' }))).toBe('refused_space');
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].accessLog;
      expect(Object.keys(t.lines).sort()).toEqual(['expired', 'extended', 'granted', 'refused_account', 'refused_entry', 'refused_space', 'revoked']);
      for (const k of ['granted', 'extended', 'expired'] as const) expect(t.lines[k]).toContain('{date}');
    }
  });

  it('a seat’s end is shown beside the professional, with a way to extend it', () => {
    const page = readFileSync(join(WEB, 'app/espacios/[id]/miembros/page.tsx'), 'utf8');
    expect(page).toContain('member.seatExpiresAt');
    expect(page).toContain('<ExtendSeat');
    const form = readFileSync(join(WEB, 'components/InviteForm.tsx'), 'utf8');
    expect(form).toContain("role === 'professional' ? { seatDays: days }");
  });
});
