import { redirect } from 'next/navigation';
import { SignOutButtons } from '@/components/SignOutButtons';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { getCurrentSession, getSpaces } from '@/lib/session.server';

/** The signed-in landing page. FR-004: it opens on the personal space. */
export default async function SignedInHome() {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const [spaces, locale] = await Promise.all([getSpaces(), getLocale()]);
  const m = MESSAGES[locale];
  const active = spaces.find((s) => s.isActive) ?? spaces[0];
  const until = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, {
    dateStyle: 'long',
    timeZone: 'America/Santo_Domingo',
  }).format(new Date(session.expiresAt));

  return (
    <div className="dash">
      <nav className="space-nav" aria-label={m.account.spacesLabel}>
        {spaces.map((space) => (
          <span key={space.id} className="space-pill" aria-current={space.isActive ? 'true' : undefined}>
            {space.kind === 'personal' ? m.spaceKinds.personal : space.name}
          </span>
        ))}
      </nav>

      <div className="dash-grid">
        <section className="hero space-hero" aria-labelledby="space-title">
          <svg className="hero-rings" viewBox="0 0 560 560" aria-hidden="true">
            <circle cx="280" cy="280" r="270" fill="none" stroke="#2346D8" />
            <circle cx="280" cy="280" r="215" fill="none" stroke="#2346D8" />
            <circle cx="280" cy="280" r="160" fill="none" stroke="#2346D8" />
            <circle cx="280" cy="280" r="105" fill="none" stroke="#FF9B6A" />
          </svg>
          <p className="eyebrow">{m.spaceKinds.personal}</p>
          <h1 id="space-title">{m.account.personalTitle}</h1>
          <p className="lead">{m.account.personalBody}</p>
          {active && (
            <dl className="facts">
              <div>
                <dt>{m.account.currency}</dt>
                <dd>{active.functionalCurrency === 'DOP' ? m.account.currencyValue : active.functionalCurrency}</dd>
              </div>
              <div>
                <dt>{m.account.timezone}</dt>
                <dd>{active.timezone === 'America/Santo_Domingo' ? m.account.timezoneValue : active.timezone}</dd>
              </div>
            </dl>
          )}
          <p className="hero-next">{m.account.next}</p>
        </section>

        <section className="card" aria-labelledby="session-title">
          <h2 id="session-title">{m.account.sessionTitle}</h2>
          <p>{format(m.account.signedInAs, { email: session.user.email })}</p>
          <p className="hint-text">{format(m.account.sessionUntil, { date: until })}</p>
          <SignOutButtons m={m.account} />
        </section>
      </div>
    </div>
  );
}
