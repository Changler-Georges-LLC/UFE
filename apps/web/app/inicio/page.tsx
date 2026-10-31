import { redirect } from 'next/navigation';
import { SignOutButtons } from '@/components/SignOutButtons';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { getCurrentSession } from '@/lib/session.server';

/** Placeholder signed-in page until the personal space (US-003) gives it real content. */
export default async function SignedInHome() {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale].account;
  const until = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, {
    dateStyle: 'long',
    timeZone: 'America/Santo_Domingo',
  }).format(new Date(session.expiresAt));

  return (
    <div className="auth">
      <section className="card" aria-labelledby="account-title">
        <h1 id="account-title">{m.greeting}</h1>
        <p>{format(m.signedInAs, { email: session.user.email })}</p>
        <p>{m.soon}</p>
        <p className="hint-text">{format(m.sessionUntil, { date: until })}</p>
        <SignOutButtons m={m} />
      </section>
    </div>
  );
}
