import Link from 'next/link';
import type { DeletionState } from '@/lib/deletion';
import { redirect } from 'next/navigation';
import { AvailablePanel } from '@/components/AvailablePanel';
import { ComingDueCard } from '@/components/ComingDueCard';
import { LeaveSpaceButton } from '@/components/LeaveSpaceButton';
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
            <div className="quick-links">
              <Link href="/libro" className="btn btn-accent">
                {m.ledger.link}
              </Link>
              <Link href="/capturar" className="btn btn-ghost">
                {m.capture.link}
              </Link>
              <Link href="/gastos" className="btn btn-ghost">
                {m.spending.link}
              </Link>
              <Link href="/presupuesto" className="btn btn-ghost">
                {m.budget.link}
              </Link>
              <Link href="/compromisos" className="btn btn-ghost">
                {m.obligations.link}
              </Link>
              <Link href="/deudas" className="btn btn-ghost">
                {m.debts.link}
              </Link>
              <Link href="/metas" className="btn btn-ghost">
                {m.goals.link}
              </Link>
              <Link href="/bienes" className="btn btn-ghost">
                {m.assets.link}
              </Link>
              <Link href="/patrimonio" className="btn btn-ghost">
                {m.netWorth.link}
              </Link>
              <Link href="/cuaderno" className="btn btn-ghost">
                {m.notebook.link}
              </Link>
              <Link href="/importar" className="btn btn-ghost">
                {m.fileImport.link}
              </Link>
              <Link href="/documentos" className="btn btn-ghost">
                {m.library.link}
              </Link>
              <Link href="/exportar" className="btn btn-ghost">
                {m.exportData.link}
              </Link>
              {active?.role === 'owner' && (
                <Link href="/auditoria" className="btn btn-ghost">
                  {m.audit.link}
                </Link>
              )}
              {active?.role === 'owner' && active.kind !== 'personal' && (
                <Link href="/espacio/eliminar" className="btn btn-ghost">
                  {m.deletion.space.link}
                </Link>
              )}
              <Link href="/cuenta/eliminar" className="btn btn-ghost">
                {m.deletion.account.link}
              </Link>
              <Link href="/evidencia" className="btn btn-ghost">
                {m.evidence.link}
              </Link>
              <Link href="/resumen" className="btn btn-ghost">
                {m.monthSummary.link}
              </Link>
              <Link href="/ano" className="btn btn-ghost">
                {m.yearReview.link}
              </Link>
              <Link href="/traspaso" className="btn btn-ghost">
                {m.rollover.link}
              </Link>
              {active.kind === 'business' && (
                <Link href="/ventas" className="btn btn-ghost">
                  {m.sales.link}
                </Link>
              )}
              {active.kind === 'business' && (
                <Link href="/compras" className="btn btn-ghost">
                  {m.purchases.link}
                </Link>
              )}
              {active.kind === 'business' && (
                <Link href="/inventario" className="btn btn-ghost">
                  {m.inventory.link}
                </Link>
              )}
              {active.kind === 'business' && (
                <Link href="/caja-chica" className="btn btn-ghost">
                  {m.pettyCash.link}
                </Link>
              )}
              {active.kind === 'business' && (
                <Link href="/conciliacion" className="btn btn-ghost">
                  {m.reconciliation.link}
                </Link>
              )}
              {active.kind === 'business' && (
                <Link href="/cuadre" className="btn btn-ghost">
                  {m.till.link}
                </Link>
              )}
              {active.kind === 'business' && (
                <Link href="/cierre" className="btn btn-ghost">
                  {m.periodClose.link}
                </Link>
              )}
              {active.kind !== 'business' && (
                <Link href="/dependientes" className="btn btn-ghost">
                  {m.dependents.link}
                </Link>
              )}
              {active.kind === 'household' && (
                <Link href="/hogar" className="btn btn-ghost">
                  {m.household.link}
                </Link>
              )}
              {active.kind === 'personal' && (
                <Link href="/ingresos" className="btn btn-ghost">
                  {m.income.link}
                </Link>
              )}
              {active.kind !== 'personal' && (active.role === 'owner' || active.role === 'administrator') && (
                <Link href={`/espacios/${active.id}/miembros`} className="btn btn-ghost">
                  {m.members.link}
                </Link>
              )}
            </div>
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
