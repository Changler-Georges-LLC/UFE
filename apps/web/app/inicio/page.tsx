import Link from 'next/link';
import type { DeletionState } from '@/lib/deletion';
import { redirect } from 'next/navigation';
import { AvailablePanel } from '@/components/AvailablePanel';
import { ComingDueCard } from '@/components/ComingDueCard';
import { LeaveSpaceButton } from '@/components/LeaveSpaceButton';
import { SectionNav } from '@/components/SectionNav';
import { SignOutButtons } from '@/components/SignOutButtons';
import { SpaceIcon } from '@/components/SpaceIcon';
import { SpaceSwitcher } from '@/components/SpaceSwitcher';
import { format, MESSAGES, type Messages } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { type AvailableMoney, horizonFromParam } from '@/lib/available';
import type { AgreementView } from '@/lib/informal';
import { comingDue, type ObligationsOutlook } from '@/lib/obligations';
import { ONBOARDING_STEPS, type OnboardingView } from '@/lib/onboarding';
import { apiGet, getCurrentSession, getSpaces, type SpaceSummary } from '@/lib/session.server';

/** The signed-in landing page. FR-004: it opens on the personal space; US-006 switches it. */
export default async function SignedInHome({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  // US-059: someone with nothing recorded anywhere starts with onboarding, not an empty screen.
  const onboardingRes = await apiGet<{ onboarding: OnboardingView }>('/v1/onboarding');
  const onboarding = onboardingRes.ok ? onboardingRes.data.onboarding : null;
  // US-068: a deletion on its way is never a surprise — it shows here until it happens or is cancelled.
  const deletionRes = await apiGet<{ state: DeletionState | null }>('/v1/me/deletion/state');
  const deletion = deletionRes.ok ? deletionRes.data.state : null;
  if (onboarding?.status === 'not_started' && onboarding.fresh) redirect('/bienvenida');
  const [spaces, locale] = await Promise.all([getSpaces(), getLocale()]);
  const m = MESSAGES[locale];
  const active = spaces.find((s) => s.isActive) ?? spaces[0];
  const params = await searchParams;
  const horizon = horizonFromParam(params.horizonte);
  const [money, outlook, agreements] = active
    ? await Promise.all([
        apiGet<AvailableMoney>(`/v1/spaces/${active.id}/available-money?horizon=${horizon}`),
        apiGet<ObligationsOutlook>(`/v1/spaces/${active.id}/obligations?days=7`),
        apiGet<{ agreements: AgreementView[] }>(`/v1/spaces/${active.id}/informal`),
      ])
    : [null, null, null];
  // US-027: what comes due this week, in the space's own calendar.
  const spaceToday = active ? new Intl.DateTimeFormat('en-CA', { timeZone: active.timezone }).format(new Date()) : '';
  const due =
    active && outlook?.ok
      ? comingDue(outlook.data, agreements?.ok ? agreements.data.agreements : [], spaceToday, outlook.data.through)
      : null;
  const createdId = params.creado;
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

      {deletion?.status === 'scheduled' && (
        <div className="notice notice-error" role="status">
          {format(m.deletion.banner, {
            date: new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { dateStyle: 'long', timeZone: 'America/Santo_Domingo' }).format(new Date(deletion.scheduledFor)),
          })}{' '}
          <Link href="/cuenta/eliminar">{m.deletion.bannerLink}</Link>
        </div>
      )}
      {/* FR-120: onboarding left part-way is one action from where it was left. */}
      {onboarding?.status === 'in_progress' && (
        <div className="notice" role="status">
          <Link href="/bienvenida">{format(m.onboarding.resume, { n: String(onboarding.stepNumber), total: String(ONBOARDING_STEPS.length) })}</Link>
        </div>
      )}
      {created?.name && (
        <div className="notice notice-ok" role="status">
          {format((created.kind === 'business' ? m.newBusiness : m.newHousehold).created, { name: created.name })}
        </div>
      )}

      <div className="dash-grid">
        {active && (
          <div className="stack-lg">
            {money?.ok && (
              <AvailablePanel
                money={money.data}
                spaceLabel={active.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[active.kind]} · ${active.name ?? ''}`}
                locale={locale}
                m={m.available}
              />
            )}
            {/* US-070 / FR-140: every part of UFE that applies here, grouped — the same list as the menu. */}
            <SectionNav space={{ id: active.id, kind: active.kind, role: active.role }} m={m.nav} />
            {due && (
              <ComingDueCard
                items={due.items}
                lapsedCount={due.lapsedCount}
                today={spaceToday}
                currency={active.functionalCurrency}
                locale={locale}
                m={m.obligations.comingDue}
              />
            )}
          </div>
        )}

        {active && active.kind !== 'personal' && active.role !== 'owner' && (
          <LeaveSpaceButton
            spaceId={active.id}
            spaceName={active.name ?? ''}
            personalSpaceId={spaces.find((s) => s.kind === 'personal')?.id ?? null}
            m={m.leave}
          />
        )}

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
