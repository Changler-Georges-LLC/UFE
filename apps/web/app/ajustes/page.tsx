import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ChangePasswordForm } from '@/components/ChangePasswordForm';
import { FiscalYearForm } from '@/components/FiscalYearForm';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { NotificationPreferences } from '@/components/NotificationPreferences';
import { ReminderToggle } from '@/components/ReminderToggle';
import type { NotificationPreferences as NoticePrefs } from '@/lib/notifications';
import { SignOutButtons } from '@/components/SignOutButtons';
import { format, MESSAGES } from '@/lib/i18n';
import type { SpacePlan } from '@/lib/plans';
import type { Subscription } from '@/lib/pricing';
import { CancelPlan } from '@/components/CancelPlan';
import { formatMinor } from '@/lib/money';
import { NEVER_GATED, PLAN_CAPABILITIES } from '@ufe/shared';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, getSpaces } from '@/lib/session.server';

/**
 * US-070 / FR-140: every setting in one place — your sign-in, your language and reminders, this
 * space's own settings, and your data (export, restore, history, deletion).
 */
export default async function SettingsPage() {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.settings;
  const spaces = await getSpaces();
  const active = spaces.find((s) => s.isActive) ?? spaces[0];
  const manages = active && (active.role === 'owner' || active.role === 'administrator');
  const [prefs, notices, year, planRes, subRes, downRes] = await Promise.all([
    apiGet<{ dueReminders: boolean }>('/v1/me/preferences'),
    apiGet<NoticePrefs>('/v1/me/notifications/preferences'),
    active?.kind === 'business' && manages ? apiGet<{ review: { period: { fiscalYearStartMonth: number } } }>(`/v1/spaces/${active.id}/periods/year`) : Promise.resolve(null),
    active ? apiGet<{ plan: SpacePlan }>(`/v1/spaces/${active.id}/plan`) : Promise.resolve(null),
    active?.role === 'owner' ? apiGet<{ subscription: Subscription | null }>(`/v1/spaces/${active.id}/subscription`) : Promise.resolve(null),
    active ? apiGet<{ report: { kept: { capability: string; kind: string; count: number }[]; members: { others: number; canInvite: boolean } } }>(`/v1/spaces/${active.id}/plan/downgrade`) : Promise.resolve(null),
  ]);
  const down = downRes?.ok ? downRes.data.report : null;
  const sub = subRes?.ok ? subRes.data.subscription : null;
  const openSub = sub && ['awaiting_payment', 'active', 'past_due'].includes(sub.status) ? sub : null;
  const plan = planRes?.ok ? planRes.data.plan : null;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'America/Santo_Domingo' }).format(new Date(iso));
  const spaceName = active ? (active.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[active.kind]} · ${active.name ?? ''}`) : '';

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="you-title">
            <h2 id="you-title">{t.you}</h2>
            <p className="hint-text">{format(m.account.signedInAs, { email: session.user.email })}</p>
            <h3>{t.password.title}</h3>
            <ChangePasswordForm m={t.password} />
          </section>
          <section className="card wide-card" aria-labelledby="session-title">
            <h2 id="session-title">{m.account.sessionTitle}</h2>
            <SignOutButtons m={m.account} />
          </section>
        </div>
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="prefs-title">
            <h2 id="prefs-title">{t.preferences}</h2>
            <LanguageSwitcher current={locale} label={m.language.label} />
            {prefs.ok && <ReminderToggle initial={prefs.data.dueReminders} m={m.obligations.reminders} />}
            {notices.ok && (
              <NotificationPreferences
                initial={notices.data}
                spaceLabels={Object.fromEntries(notices.data.spaces.map(({ space: s }) => [s.id, s.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[s.kind]} · ${s.name ?? ''}`]))}
                m={m.notifications.prefs}
              />
            )}
          </section>
          {plan && (
            <section className="card wide-card" id="plan" aria-labelledby="plan-title">
              <h2 id="plan-title">{m.plans.title}</h2>
              {openSub && (
                <>
                  <p>
                    {format(m.pricing.order, {
                      plan: m.plans.names[openSub.plan],
                      amount: formatMinor(openSub.amountMinor, openSub.currency, locale),
                      every: m.pricing.every[openSub.cadence],
                      method: m.pricing.methods[openSub.method].toLowerCase(),
                    })}
                  </p>
                  <CancelPlan spaceId={active!.id} cancelAt={openSub.cancelAt} plan={m.plans.names[openSub.plan]} m={m.plans.cancel} locale={locale} />
                </>
              )}
              <p>
                {plan.status === 'active'
                  ? format(m.plans.statusActive, { plan: m.plans.names[plan.paidPlan], date: day(`${plan.paidThrough}T12:00:00Z`) })
                  : plan.status === 'trial'
                    ? format(m.plans.statusTrial, { plan: m.plans.names[plan.paidPlan], date: day(plan.trialEndsAt!) })
                    : format(m.plans.statusFree, { plan: m.plans.names[plan.paidPlan] })}
              </p>
              {plan.status === 'free' && down && (down.kept.length > 0 || down.members.others > 0) && (
                <div className="notice notice-info stack">
                  <strong>{format(m.plans.keptTitle, { plan: m.plans.names[plan.paidPlan] })}</strong>
                  {down.kept.length > 0 && <span>{down.kept.map((k) => format(m.plans.keptLine, { what: m.plans.kinds[k.kind as keyof typeof m.plans.kinds] ?? k.kind, n: String(k.count) })).join(' · ')}</span>}
                  <span>{m.plans.keptHelp}</span>
                  {down.members.others > 0 && !down.members.canInvite && <span>{format(m.plans.membersNote, { n: String(down.members.others) })}</span>}
                </div>
              )}
              <h3>{format(m.plans.unlocksTitle, { plan: m.plans.names[plan.paidPlan] })}</h3>
              <ul className="stack">
                {PLAN_CAPABILITIES[plan.paidPlan].map((c) => (
                  <li key={c} className="hint-text">
                    {m.plans.capabilities[c]}
                  </li>
                ))}
              </ul>
              <h3>{m.plans.neverTitle}</h3>
              <p className="hint-text">{NEVER_GATED.map((k) => m.plans.never[k]).join(' · ')}</p>
              <p className="hint-text">{m.plans.noCard}</p>
              <Link href="/planes" className="btn btn-ghost">
                {m.plans.seePrices}
              </Link>
            </section>
          )}
          {active && (
            <section className="card wide-card" aria-labelledby="space-title">
              <h2 id="space-title">{format(t.space, { space: spaceName })}</h2>
              {year?.ok && <FiscalYearForm spaceId={active.id} startMonth={year.data.review.period.fiscalYearStartMonth} m={m.yearReview} />}
              <div className="quick-links">
                {active.kind !== 'personal' && manages && (
                  <Link href={`/espacios/${active.id}/miembros`} className="btn btn-ghost">
                    {m.nav.items.members}
                  </Link>
                )}
                <Link href="/libro/categorias" className="btn btn-ghost">
                  {m.nav.items.categories}
                </Link>
                {active.role === 'owner' && (
                  <Link href="/auditoria" className="btn btn-ghost">
                    {m.nav.items.audit}
                  </Link>
                )}
                {active.role === 'owner' && active.kind !== 'personal' && (
                  <Link href="/espacio/eliminar" className="btn btn-ghost">
                    {m.deletion.space.link}
                  </Link>
                )}
              </div>
            </section>
          )}
          <section className="card wide-card" aria-labelledby="data-title">
            <h2 id="data-title">{t.data}</h2>
            <p className="hint-text">{t.dataHelp}</p>
            <div className="quick-links">
              <Link href="/exportar" className="btn btn-ghost">
                {t.exportRestore}
              </Link>
              <Link href="/evidencia" className="btn btn-ghost">
                {m.nav.items.evidence}
              </Link>
              <Link href="/cuenta/eliminar" className="btn btn-ghost">
                {m.deletion.account.link}
              </Link>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
