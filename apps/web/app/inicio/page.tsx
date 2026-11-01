import Link from 'next/link';
import { redirect } from 'next/navigation';
import { SignOutButtons } from '@/components/SignOutButtons';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { getCurrentSession, getSpaces } from '@/lib/session.server';

/** The signed-in landing page. FR-004: it opens on the personal space. */
export default async function SignedInHome({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const [spaces, locale] = await Promise.all([getSpaces(), getLocale()]);
  const m = MESSAGES[locale];
  const active = spaces.find((s) => s.isActive) ?? spaces[0];
  const createdId = (await searchParams).creado;
  const created = typeof createdId === 'string' ? spaces.find((s) => s.id === createdId) : undefined;
  const until = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, {
    dateStyle: 'long',
    timeZone: 'America/Santo_Domingo',
  }).format(new Date(session.expiresAt));

  return (
    <div className="dash">
      <div className="space-bar">
        <nav className="space-nav" aria-label={m.account.spacesLabel}>
          {spaces.map((space) => (
            <span key={space.id} className="space-pill" aria-current={space.isActive ? 'true' : undefined}>
              <SpaceIcon kind={space.kind} />
              {space.kind === 'personal' ? m.spaceKinds.personal : space.name}
            </span>
          ))}
        </nav>
        <div className="space-actions">
          <Link href="/espacios/nuevo?tipo=hogar" className="btn btn-ghost">
            <SpaceIcon kind="household" />
            {m.newHousehold.link}
          </Link>
          <Link href="/espacios/nuevo?tipo=negocio" className="btn btn-ghost">
            <SpaceIcon kind="business" />
            {m.newBusiness.link}
          </Link>
        </div>
      </div>

      {created?.name && (
        <div className="notice notice-ok" role="status">
          {format((created.kind === 'business' ? m.newBusiness : m.newHousehold).created, { name: created.name })}
        </div>
      )}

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

function SpaceIcon({ kind }: { kind: 'personal' | 'household' | 'business' }) {
  const paths = {
    personal: (
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
      </>
    ),
    household: (
      <>
        <path d="M3 11l9-7 9 7" />
        <path d="M5 10v10h14V10" />
      </>
    ),
    business: (
      <>
        <path d="M4 9h16l-1-5H5z" />
        <path d="M5 9v11h14V9" />
        <path d="M10 20v-5h4v5" />
      </>
    ),
  };
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[kind]}
    </svg>
  );
}
