import Link from 'next/link';
import type { DeletionState } from '@/lib/deletion';
import { redirect } from 'next/navigation';
import { AvailablePanel } from '@/components/AvailablePanel';
import { ComingDueCard } from '@/components/ComingDueCard';
import { LeaveSpaceButton } from '@/components/LeaveSpaceButton';
import { SpaceIcon } from '@/components/SpaceIcon';
import { SpaceSwitcher } from '@/components/SpaceSwitcher';
import { format, MESSAGES, type Messages } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { type AvailableMoney, horizonFromParam } from '@/lib/available';
import type { GoalView } from '@/lib/goals';
import { accountName, type LedgerAccount, type LedgerEntry } from '@/lib/ledger';
import { formatMinor } from '@/lib/money';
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
  const [money, outlook, agreements, entriesRes, accountsRes, goalsRes] = active
    ? await Promise.all([
        apiGet<AvailableMoney>(`/v1/spaces/${active.id}/available-money?horizon=${horizon}`),
        apiGet<ObligationsOutlook>(`/v1/spaces/${active.id}/obligations?days=7`),
        apiGet<{ agreements: AgreementView[] }>(`/v1/spaces/${active.id}/informal`),
        apiGet<{ entries: LedgerEntry[] }>(`/v1/spaces/${active.id}/entries?limit=6`),
        apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${active.id}/accounts`),
        apiGet<{ goals: GoalView[] }>(`/v1/spaces/${active.id}/goals`),
      ])
    : [null, null, null, null, null, null];
  const accounts = new Map((accountsRes?.ok ? accountsRes.data.accounts : []).map((a) => [a.id, a]));
  const currency = active?.functionalCurrency ?? 'DOP';
  const money$ = (minor: string) => formatMinor(minor, currency, locale);
  const shortDay = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  // Each recent entry, read for a person: what it was, the money account it touched, and its effect on their money.
  const recent = (entriesRes?.ok ? entriesRes.data.entries : []).slice(0, 6).map((e) => {
    const moneyLines = e.lines.filter((l) => accounts.get(l.accountId)?.moneyKind);
    const other = e.lines.find((l) => !accounts.get(l.accountId)?.moneyKind);
    const effect = moneyLines.reduce((s, l) => s + (l.direction === 'debit' ? BigInt(l.amountMinor) : -BigInt(l.amountMinor)), 0n);
    const moved = moneyLines.filter((l) => l.direction === 'debit').reduce((s, l) => s + BigInt(l.amountMinor), 0n);
    const name = (id: string | undefined) => {
      const a = id ? accounts.get(id) : undefined;
      return a ? accountName(a, m.accountNames) : '';
    };
    return {
      id: e.id,
      date: shortDay.format(new Date(`${e.date}T00:00:00Z`)),
      description: e.description,
      category: e.isTransfer ? m.homeBoard.transfer : name(other?.accountId),
      account: [...new Set(moneyLines.map((l) => name(l.accountId)))].join(' → '),
      transfer: Boolean(e.isTransfer),
      amount: e.isTransfer ? money$(moved.toString()) : `${effect > 0n ? '+' : effect < 0n ? '−' : ''}${money$((effect < 0n ? -effect : effect).toString())}`,
      direction: e.isTransfer ? 'move' : effect > 0n ? 'in' : 'out',
    };
  });
  const goals = (goalsRes?.ok ? goalsRes.data.goals : []).filter((g) => g.status === 'active').slice(0, 2);
  const todayLong = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: active?.timezone ?? 'America/Santo_Domingo' }).format(new Date());
  // US-027: what comes due this week, in the space's own calendar.
  const spaceToday = active ? new Intl.DateTimeFormat('en-CA', { timeZone: active.timezone }).format(new Date()) : '';
  const due =
    active && outlook?.ok
      ? comingDue(outlook.data, agreements?.ok ? agreements.data.agreements : [], spaceToday, outlook.data.through)
      : null;
  const createdId = params.creado;
  const created = typeof createdId === 'string' ? spaces.find((s) => s.id === createdId) : undefined;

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

      {active && (
        <div className="home-head">
          <h1>{active.kind === 'personal' ? m.spaceKinds.personal : (active.name ?? m.spaceKinds[active.kind])}</h1>
          <p>{todayLong}</p>
        </div>
      )}

      {active && (
        <div className="home-row">
          {money?.ok && (
            <div className="home-wide">
              <AvailablePanel
                money={money.data}
                spaceLabel={active.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[active.kind]} · ${active.name ?? ''}`}
                locale={locale}
                m={m.available}
              />
            </div>
          )}
          {due && (
            <div className="home-narrow">
              <ComingDueCard items={due.items} lapsedCount={due.lapsedCount} today={spaceToday} currency={active.functionalCurrency} locale={locale} m={m.obligations.comingDue} />
            </div>
          )}
        </div>
      )}

      {active && (
        <nav className="quick-actions" aria-label={m.homeBoard.quickTitle}>
          {active.kind === 'personal' && (
            <Link href="/ingresos" className="quick-action">
              <span className="quick-action-icon is-in" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5m0 14-5-5m5 5 5-5" /></svg>
              </span>
              <span className="quick-action-text"><strong>{m.homeBoard.income}</strong><span>{m.homeBoard.incomeHint}</span></span>
            </Link>
          )}
          <Link href="/libro#transferir" className="quick-action">
            <span className="quick-action-icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 7h12l-3-3M17 17H5l3 3" /></svg>
            </span>
            <span className="quick-action-text"><strong>{m.homeBoard.transferAction}</strong><span>{m.homeBoard.transferHint}</span></span>
          </Link>
          <Link href="/documentos" className="quick-action">
            <span className="quick-action-icon is-warm" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5M10 13h6M10 17h4" /></svg>
            </span>
            <span className="quick-action-text"><strong>{m.homeBoard.receipt}</strong><span>{m.homeBoard.receiptHint}</span></span>
          </Link>
          <Link href="/asistente" className="quick-action">
            <span className="quick-action-icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l1.8 4.6L18 9l-4.2 1.4L12 15l-1.8-4.6L6 9l4.2-1.4z" /></svg>
            </span>
            <span className="quick-action-text"><strong>{m.homeBoard.explain}</strong><span>{m.homeBoard.explainHint}</span></span>
          </Link>
        </nav>
      )}

      {active && (
        <div className="home-row">
          <section className="home-wide home-card" aria-labelledby="recent-title">
            <div className="home-card-head">
              <h2 id="recent-title">{m.homeBoard.recentTitle}</h2>
              <Link href="/libro">{m.homeBoard.seeAll}</Link>
            </div>
            {recent.length === 0 ? (
              <p className="hint-text">{m.homeBoard.recentEmpty}</p>
            ) : (
              <div className="table-scroll">
                <table className="home-table">
                  <thead>
                    <tr>
                      <th scope="col">{m.homeBoard.colDate}</th>
                      <th scope="col">{m.homeBoard.colWhat}</th>
                      <th scope="col">{m.homeBoard.colAccount}</th>
                      <th scope="col" className="num-col">{m.homeBoard.colAmount}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((r) => (
                      <tr key={r.id}>
                        <td className="muted-cell">{r.date}</td>
                        <td>
                          <Link href={`/libro/asientos/${r.id}`} className="row-title">{r.description}</Link>
                          {r.category && <span className="row-sub">{r.category}</span>}
                        </td>
                        <td className="muted-cell">{r.account}</td>
                        <td className={`num num-col amount-${r.direction}`}>{r.amount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {goals.length > 0 && (
            <section className="home-narrow home-card" aria-labelledby="goals-title">
              <div className="home-card-head">
                <h2 id="goals-title">{m.homeBoard.goalsTitle}</h2>
                <Link href="/metas">{m.homeBoard.seeGoals}</Link>
              </div>
              {goals.map((g) => (
                <div key={g.id} className="goal-mini">
                  <div className="goal-mini-head">
                    <strong>{g.name}</strong>
                    {g.progress && <span className="num">{Math.floor(g.progress.percent)}%</span>}
                  </div>
                  {g.progress && (
                    <div className="goal-mini-bar" role="progressbar" aria-label={g.name} aria-valuenow={Math.floor(g.progress.percent)} aria-valuemin={0} aria-valuemax={100}>
                      <span style={{ width: `${Math.min(100, g.progress.percent)}%` }} />
                    </div>
                  )}
                  <span className="hint-text">
                    {g.progress ? format(m.homeBoard.goalOf, { saved: money$(g.progress.savedMinor), target: money$(g.targetMinor) }) : money$(g.targetMinor)}
                  </span>
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      {active && active.kind !== 'personal' && active.role !== 'owner' && (
        <LeaveSpaceButton spaceId={active.id} spaceName={active.name ?? ''} personalSpaceId={spaces.find((s) => s.kind === 'personal')?.id ?? null} m={m.leave} />
      )}
    </div>
  );
}

function spaceLabel(space: SpaceSummary, m: Messages): string {
  return space.kind === 'personal' ? m.spaceKinds.personal : (space.name ?? m.spaceKinds[space.kind]);
}
