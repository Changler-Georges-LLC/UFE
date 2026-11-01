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

describe('space invitation email', () => {
  const job = {
    kind: 'space-invitation' as const,
    to: 'luis@example.com',
    inviterEmail: 'maria@example.com',
    spaceKind: 'household' as const,
    spaceName: 'Casa Peralta',
    role: 'contributor' as const,
    acceptUrl: 'https://app.ufe.test/invitacion?token=abc_DEF-123',
    expiresAt: '2026-11-21T15:00:00.000Z',
  };

  it.each(LOCALES)('names who invited, to what, with which role, and links to it in %s', (locale) => {
    const email = renderEmail({ ...job, locale });
    expect(email.subject).toContain('Casa Peralta');
    expect(email.text).toContain('maria@example.com');
    expect(email.html).toContain(`href="${job.acceptUrl}"`);
    expect(email.text).toMatch(/2026/);
  });

  it('reads naturally in Spanish and says nothing is granted yet', () => {
    const email = renderEmail({ ...job, locale: 'es' });
    expect(email.text).toContain('maria@example.com te invitó a unirte al hogar «Casa Peralta» en UFE como colaborador/a.');
    expect(email.text).toContain('No tendrás acceso a nada hasta que aceptes la invitación.');
  });

  it('escapes a space name chosen by the inviter', () => {
    const email = renderEmail({ ...job, locale: 'en', spaceName: '<img src=x onerror=alert(1)>' });
    expect(email.html).not.toContain('<img src=x');
    expect(email.html).toContain('&lt;img src=x');
  });
});

describe('punctuation', () => {
  // 20:47 in Santo Domingo; es-DO writes it "8:47 p. m.", which must not gain a second period.
  const evening = '2026-11-08T00:47:00.000Z';
  const jobs = [
    { kind: 'verify-email' as const, to: 'a@b.do', verifyUrl: 'https://x.test/v', expiresAt: evening },
    { kind: 'password-reset' as const, to: 'a@b.do', resetUrl: 'https://x.test/r', expiresAt: evening },
    { kind: 'password-changed' as const, to: 'a@b.do', changedAt: evening, forgotUrl: 'https://x.test/f' },
    {
      kind: 'space-invitation' as const,
      to: 'a@b.do',
      inviterEmail: 'm@b.do',
      spaceKind: 'business' as const,
      spaceName: 'Colmado',
      role: 'viewer' as const,
      acceptUrl: 'https://x.test/i',
      expiresAt: evening,
    },
  ];

  it.each(LOCALES.flatMap((locale) => jobs.map((job) => [locale, job.kind, job] as const)))(
    'no double period in %s %s',
    (locale, _kind, job) => {
      const email = renderEmail({ ...job, locale });
      expect(email.text).not.toMatch(/\.\./);
      expect(email.html).not.toMatch(/\.\./);
    },
  );

  it('keeps the abbreviation and one period in Spanish', () => {
    const email = renderEmail({ ...jobs[3]!, locale: 'es' });
    expect(email.text).toMatch(/8:47\s?p\.\s?m\.\n/);
  });
});
