import Link from 'next/link';
import { redirect } from 'next/navigation';
import { SignOutButtons } from '@/components/SignOutButtons';
import { SpaceIcon } from '@/components/SpaceIcon';
import { SpaceSwitcher } from '@/components/SpaceSwitcher';
import { format, MESSAGES, type Messages } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { getCurrentSession, getSpaces, type SpaceSummary } from '@/lib/session.server';

/** The signed-in landing page. FR-004: it opens on the personal space; US-006 switches it. */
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
        <SpaceSwitcher
          label={m.account.spacesLabel}
          m={m.switcher}
          spaces={spaces.map((s) => ({ id: s.id, kind: s.kind, label: spaceLabel(s, m), isActive: s.id === active?.id }))}
        />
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
        {active && <SpaceHero space={active} m={m} />}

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

function spaceLabel(space: SpaceSummary, m: Messages): string {
  return space.kind === 'personal' ? m.spaceKinds.personal : (space.name ?? m.spaceKinds[space.kind]);
}

function SpaceHero({ space, m }: { space: SpaceSummary; m: Messages }) {
  const name = space.name ?? '';
  const copy = {
    personal: { title: m.account.personalTitle, body: m.account.personalBody },
    household: { title: format(m.account.householdTitle, { name }), body: m.account.householdBody },
    business: { title: format(m.account.businessTitle, { name }), body: m.account.businessBody },
  }[space.kind];

  return (
    <section className="hero space-hero" aria-labelledby="space-title">
      <svg className="hero-rings" viewBox="0 0 560 560" aria-hidden="true">
        <circle cx="280" cy="280" r="270" fill="none" stroke="#2346D8" />
        <circle cx="280" cy="280" r="215" fill="none" stroke="#2346D8" />
        <circle cx="280" cy="280" r="160" fill="none" stroke="#2346D8" />
        <circle cx="280" cy="280" r="105" fill="none" stroke="#FF9B6A" />
      </svg>
      <p className="eyebrow">{m.spaceKinds[space.kind]}</p>
      <h1 id="space-title">{copy.title}</h1>
      <p className="lead">{copy.body}</p>
      <dl className="facts">
        <div>
          <dt>{m.account.currency}</dt>
          <dd>{space.functionalCurrency === 'DOP' ? m.account.currencyValue : space.functionalCurrency}</dd>
        </div>
        <div>
          <dt>{m.account.timezone}</dt>
          <dd>{space.timezone === 'America/Santo_Domingo' ? m.account.timezoneValue : space.timezone}</dd>
        </div>
      </dl>
      <div className="hero-actions">
        <Link href="/libro" className="btn btn-accent">
          {m.ledger.link}
        </Link>
      </div>
      {space.kind !== 'personal' && (space.role === 'owner' || space.role === 'administrator') && (
        <Link href={`/espacios/${space.id}/miembros`} className="btn btn-on-dark hero-link">
          {m.members.link}
        </Link>
      )}
      <p className="hero-next">{m.account.next}</p>
    </section>
  );
}
