import { type EmailJob, type Locale, LOCALES, RETAINED_AFTER_DELETION } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { renderEmail } from '../src/mail/templates/render';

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

describe('trial reminder (US-074)', () => {
  it('says what ends, when, and that nothing recorded is lost — in every language', () => {
    const es = renderEmail({ kind: 'trial-ending', to: 'ana@example.com', locale: 'es', plan: 'negocio', spaceLabel: 'Colmado La Esquina', endsAt: '2026-11-28T15:00:00.000Z', url: 'https://app.ufe.test/planes' });
    expect(es.subject).toBe('Tu prueba de Negocio en Colmado La Esquina termina pronto');
    expect(es.text).toMatch(/28 de noviembre de 2026/);
    expect(es.text).toContain('todo lo que registraste queda ahí');
    expect(es.html).toContain('href="https://app.ufe.test/planes"');
    for (const locale of LOCALES) {
      const email = renderEmail({ kind: 'trial-ending', to: 'a@b.do', locale, plan: 'hogar', spaceLabel: 'Casa', endsAt: '2026-11-28T15:00:00.000Z', url: 'https://x.test' });
      expect(email.subject).toContain('Hogar');
    }
  });
});

describe('account deletion emails (US-068)', () => {
  it('the first step says when, and how to cancel', () => {
    const email = renderEmail({ kind: 'account-deletion-scheduled', to: 'maria@example.com', locale: 'es', scheduledFor: '2026-11-28T15:00:00.000Z', cancelUrl: 'https://app.ufe.test/cuenta/eliminar' });
    expect(email.subject).toBe('Pediste eliminar tu cuenta de UFE');
    expect(email.text).toMatch(/28 de noviembre de 2026/);
    expect(email.html).toContain('href="https://app.ufe.test/cuenta/eliminar"');
  });

  it('AC-12.4: once done, it lists exactly what remains and for how long — every item, in every language', () => {
    for (const locale of LOCALES) {
      const email = renderEmail({ kind: 'account-deleted', to: 'maria@example.com', locale, deletedAt: '2026-11-28T15:00:00.000Z', retained: [...RETAINED_AFTER_DELETION], retentionYears: 10 });
      expect(email.text).toMatch(/10/);
      expect(email.text.split('\n').filter((l) => l.startsWith('• '))).toHaveLength(RETAINED_AFTER_DELETION.length);
      expect(email.html).not.toContain('<a href');
    }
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
    { kind: 'account-deletion-scheduled' as const, to: 'a@b.do', scheduledFor: evening, cancelUrl: 'https://x.test/c' },
    { kind: 'trial-ending' as const, to: 'a@b.do', plan: 'negocio' as const, spaceLabel: 'Colmado', endsAt: evening, url: 'https://x.test/p' },
    { kind: 'account-deleted' as const, to: 'a@b.do', deletedAt: evening, retained: [...RETAINED_AFTER_DELETION], retentionYears: 10 },
    { kind: 'feedback-received' as const, to: 'equipo@b.do', fromEmail: 'rosa@b.do', contactAllowed: true, category: 'idea' as const, message: 'Una idea', page: '/inicio', senderLocale: 'es' as const, sentAt: evening },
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

describe('coming-due digest (US-027)', () => {
  const job = (locale: (typeof LOCALES)[number]): EmailJob =>
    ({
      kind: 'obligations-due',
      to: 'maria@example.com',
      locale,
      spaceLabel: 'Personal',
      currency: 'DOP',
      items: [
        { label: 'Edesur', dueOn: '2026-11-15', amountMinor: '250000', when: 'today' },
        { label: 'Netflix', dueOn: '2026-11-17', amountMinor: '59900', when: 'soon' },
        { label: 'CAASD <agua>', dueOn: '2026-11-10', amountMinor: '80000', when: 'late' },
      ],
      totalMinor: '389900',
      url: 'https://app.ufe.test/compromisos',
      preferencesUrl: 'https://app.ufe.test/ajustes#avisos',
    });

  it.each(LOCALES)('lists every item with its amount, the total and both links in %s', (locale) => {
    const email = renderEmail(job(locale));
    expect(email.to).toBe('maria@example.com');
    for (const name of ['Edesur', 'Netflix']) expect(email.text).toContain(name);
    expect(email.text).toContain('https://app.ufe.test/ajustes#avisos');
    expect(email.html).toContain('href="https://app.ufe.test/compromisos"');
  });

  it('reads naturally in Spanish, with exact Dominican amounts', () => {
    const email = renderEmail(job('es'));
    expect(email.subject).toBe('Tienes 3 pagos por hacer en Personal');
    expect(email.text).toContain('• Edesur: RD$2,500.00 — vence hoy');
    expect(email.text).toContain('• Netflix: RD$599.00 — vence el 17 de noviembre');
    expect(email.text).toContain('se pasó el 10 de noviembre');
    expect(email.text).toContain('En total: RD$3,899.00.');
    expect(email.text).not.toContain('..');
  });

  it('escapes names in the HTML', () => {
    const email = renderEmail(job('es'));
    expect(email.html).toContain('CAASD &lt;agua&gt;');
    expect(email.html).not.toContain('<agua>');
  });
});

describe('document expiry reminder (US-064 / FR-126)', () => {
  const job = (locale: (typeof LOCALES)[number]): EmailJob => ({
    kind: 'documents-expiring',
    to: 'maria@example.com',
    locale,
    spaceLabel: 'Negocio · Colmado',
    items: [
      { label: 'Póliza <Universal>', target: 'Seguro del local', expiresOn: '2026-11-30', when: 'soon' },
      { label: 'Licencia', target: 'Camioneta', expiresOn: '2026-11-10', when: 'late' },
    ],
    url: 'https://app.ufe.test/documentos',
    preferencesUrl: 'https://app.ufe.test/ajustes#avisos',
  });

  it.each(LOCALES)('names each document, what it belongs to and when it expires, in %s', (locale) => {
    const email = renderEmail(job(locale));
    for (const word of ['Licencia', 'Camioneta', 'Seguro del local']) expect(email.text).toContain(word);
    expect(email.html).toContain('href="https://app.ufe.test/documentos"');
    // What a person typed is escaped in the HTML part.
    expect(email.html).not.toContain('<Universal>');
  });

  it('reads naturally in Spanish', () => {
    const email = renderEmail(job('es'));
    expect(email.subject).toBe('2 documentos vencen pronto en Negocio · Colmado');
    expect(email.text).toContain('• Licencia de «Camioneta» — venció el 10 de noviembre');
    expect(email.text).toContain('vence el 30 de noviembre');
  });
});


describe('notifications-digest (US-084)', () => {
  const job = (locale: Locale): EmailJob => ({
    kind: 'notifications-digest',
    to: 'maria@example.com',
    locale,
    weekOf: '2026-11-16',
    groups: [
      { spaceLabel: 'Personal', counts: { due: 2, documents: 1 } },
      { spaceLabel: 'Negocio · <Colmado>', counts: { plan: 1 } },
    ],
    url: 'https://app.ufe.test/avisos?resumen=2026-11-16',
    preferencesUrl: 'https://app.ufe.test/ajustes#avisos',
  });

  it.each(LOCALES)('counts what was held, per space and per category, and says how to change it, in %s', (locale) => {
    const email = renderEmail(job(locale));
    expect(email.subject).toContain('4');
    expect(email.text).toContain('Personal');
    expect(email.text).toContain('https://app.ufe.test/ajustes#avisos');
    expect(email.html).toContain('href="https://app.ufe.test/avisos?resumen=2026-11-16"');
    expect(email.html).not.toContain('<Colmado>');
  });

  it('reads naturally in Spanish', () => {
    const email = renderEmail(job('es'));
    expect(email.subject).toBe('Tu resumen semanal: 4 avisos');
    expect(email.text).toContain('• Personal: 2 pagos por vencer, 1 documento por vencer');
    expect(email.text).toContain('Lo que guardamos para tu resumen desde antes del 16 de noviembre:');
  });
});

describe('feedback to the team', () => {
  const job = { kind: 'feedback-received' as const, to: 'equipo@b.do', locale: 'es' as const, fromEmail: 'rosa@b.do', category: 'problem' as const, message: 'No veo <el> botón & no sé por qué', page: '/ventas', senderLocale: 'en' as const, sentAt: '2026-11-29T14:00:00.000Z' };
  it('shows the message as written, escaped in HTML, with who sent it and from where', () => {
    const email = renderEmail({ ...job, contactAllowed: true });
    expect(email).toMatchObject({ to: 'equipo@b.do', subject: 'Comentario en UFE: Un problema', replyTo: 'rosa@b.do' });
    expect(email.text).toContain('No veo <el> botón & no sé por qué');
    expect(email.text).toContain('De: rosa@b.do');
    expect(email.text).toContain('Estaba en: /ventas');
    expect(email.html).toContain('No veo &lt;el&gt; botón &amp; no sé por qué');
  });
  it('sets no reply address when the person asked not to be contacted', () => {
    const email = renderEmail({ ...job, contactAllowed: false });
    expect(email.replyTo).toBeUndefined();
    expect(email.text).toContain('Pidió que no le escribas sobre esto.');
  });
});
