import { LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { renderEmail } from '../src/templates/render';

const verifyUrl = 'https://app.ufe.test/verificar?token=abc_DEF-123';

describe('verification email', () => {
  it.each(LOCALES)('renders the link and the expiry in %s', (locale) => {
    const email = renderEmail({
      kind: 'verify-email',
      to: 'maria@example.com',
      locale,
      verifyUrl,
      expiresAt: '2026-11-15T15:00:00.000Z',
    });
    expect(email.to).toBe('maria@example.com');
    expect(email.text).toContain(verifyUrl);
    expect(email.html).toContain(`href="${verifyUrl}"`);
    expect(email.text).toMatch(/2026/);
  });

  it('is in Spanish by default copy and shows Dominican time', () => {
    const email = renderEmail({
      kind: 'verify-email',
      to: 'maria@example.com',
      locale: 'es',
      verifyUrl,
      expiresAt: '2026-11-15T15:00:00.000Z',
    });
    expect(email.subject).toBe('Confirma tu correo en UFE');
    // 15:00 UTC is 11:00 in Santo Domingo (UTC−4, no daylight saving).
    expect(email.text).toMatch(/15 de noviembre de 2026/);
    expect(email.text).toMatch(/11:00/);
  });

  it('escapes anything that could break out of the HTML', () => {
    const email = renderEmail({
      kind: 'verify-email',
      to: 'maria@example.com',
      locale: 'en',
      verifyUrl: 'https://app.ufe.test/verificar?token="><script>',
      expiresAt: '2026-11-15T15:00:00.000Z',
    });
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&quot;&gt;&lt;script&gt;');
  });
});

describe('already-registered email', () => {
  it.each(LOCALES)('links to sign-in in %s', (locale) => {
    const email = renderEmail({
      kind: 'already-registered',
      to: 'maria@example.com',
      locale,
      signInUrl: 'https://app.ufe.test/entrar',
    });
    expect(email.html).toContain('href="https://app.ufe.test/entrar"');
    expect(email.subject.length).toBeGreaterThan(0);
  });
});

describe('password emails', () => {
  it.each(LOCALES)('the reset email carries the link and its expiry in %s', (locale) => {
    const resetUrl = 'https://app.ufe.test/restablecer?token=abc_DEF-123';
    const email = renderEmail({
      kind: 'password-reset',
      to: 'maria@example.com',
      locale,
      resetUrl,
      expiresAt: '2026-11-14T16:00:00.000Z',
    });
    expect(email.html).toContain(`href="${resetUrl}"`);
    expect(email.text).toContain(resetUrl);
    expect(email.text).toMatch(/2026/);
  });

  it('the changed-password notice says when, in Dominican time, and how to undo it', () => {
    const email = renderEmail({
      kind: 'password-changed',
      to: 'maria@example.com',
      locale: 'es',
      changedAt: '2026-11-14T15:00:00.000Z',
      forgotUrl: 'https://app.ufe.test/recuperar',
    });
    expect(email.subject).toBe('Tu contraseña de UFE cambió');
    expect(email.text).toMatch(/14 de noviembre de 2026/);
    expect(email.text).toMatch(/11:00/);
    expect(email.html).toContain('href="https://app.ufe.test/recuperar"');
  });
});
