import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AvailablePanel } from '@/components/AvailablePanel';
import { ExpectedForm } from '@/components/ExpectedForm';
import { NewAccountForm } from '@/components/NewAccountForm';
import { ObligationForm } from '@/components/ObligationControls';
import { NotNow, PathChooser, StepNav } from '@/components/Onboarding';
import type { AvailableMoney } from '@/lib/available';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { ObligationsOutlook } from '@/lib/obligations';
import { neighbours, ONBOARDING_STEPS, type OnboardingView } from '@/lib/onboarding';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/**
 * US-059 / FR-119, FR-120, AC-11.1, AC-11.2: the first run. Choose who the money is for, say where it
 * is, what comes in and what must be paid — and arrive at a working available-money figure, explained.
 * The step is kept on the server: leaving and coming back continues where it was left.
 */
export default async function OnboardingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.onboarding;
  const res = await apiGet<{ onboarding: OnboardingView }>('/v1/onboarding');
  if (!res.ok) redirect('/inicio');
  const o = res.data.onboarding;
  const total = ONBOARDING_STEPS.length;

  // "Claridad": a segmented progress bar — done steps checked, the current one half-filled, labels always visible.
  const steps = (current: number) => (
    <ol className="progress-steps" aria-label={format(t.progress, { n: String(current), total: String(total) })}>
      {ONBOARDING_STEPS.map((s, i) => {
        const state = i + 1 < current ? 'done' : i + 1 === current ? 'current' : 'todo';
        return (
          <li key={s} className={`progress-step is-${state}`} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="progress-step-bar" aria-hidden="true" />
            <span className="progress-step-name">
              {state === 'done' && (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m5 12 5 5 9-10" />
                </svg>
              )}
              {t.stepNames[s]}
            </span>
          </li>
        );
      })}
    </ol>
  );
  const head = (current: number, title: string, lead: string) => (
    <div className="setup-head">
      <p className="setup-eyebrow">
        {t.title} · {format(t.progress, { n: String(current), total: String(total) })}
      </p>
      <h1>{title}</h1>
      <p className="setup-lead">{lead}</p>
      {steps(current)}
    </div>
  );

  // Step one — or again, when asked, to set up another space once one is done.
  const another = (await searchParams).otro === '1';
  const finished = o.status === 'completed' && !another;
  if ((o.status !== 'in_progress' && !finished) || !o.spaceId || !o.step) {
    return (
      <div className="dash">
        {head(1, t.stepNames.path, t.lead)}
        <section className="card wide-card" aria-labelledby="path-title">
          <h2 id="path-title">{o.status === 'completed' ? t.another : t.stepNames.path}</h2>
          {o.status === 'completed' && <p className="hint-text">{t.completedTitle}</p>}
          <PathChooser m={t} />
          <NotNow m={t} />
        </section>
      </div>
    );
  }

  const spaceId = o.spaceId;
  const step = o.step;
  const detail = await apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const { next, back } = neighbours(step);
  const accountsRes = await apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`);
  const accounts = accountsRes.ok ? accountsRes.data.accounts : [];

  let body: React.ReactNode = null;
  if (step === 'money') {
    const held = accounts.filter((a) => a.moneyKind && !a.isGroup && !a.archived);
    body = (
      <>
        <section className="card wide-card" aria-labelledby="accounts-title">
          <h2 id="accounts-title">{t.yourAccounts}</h2>
          {held.length === 0 ? (
            <p className="hint-text">{t.noAccounts}</p>
          ) : (
            <ul className="entries">
              {held.map((a) => (
                <li key={a.id} className="entry-row">
                  <span className="person-name">{accountName(a, m.accountNames)}</span>
                  <span className="num entry-amount">{money(a.balanceMinor)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <p className="hint-text">
          <Link href="/cuaderno">{m.notebook.onboardingHint}</Link>
        </p>
        <NewAccountForm spaceId={spaceId} currency={space.functionalCurrency} privateToMe={space.kind === 'household'} stayHere today={today} locale={locale} m={m.moneyAccounts} />
      </>
    );
  } else if (step === 'income') {
    body = <ExpectedForm spaceId={spaceId} currency={space.functionalCurrency} accounts={accounts} today={today} locale={locale} m={m.income.expected.form} names={m.accountNames} />;
  } else if (step === 'commitments') {
    const outlook = await apiGet<ObligationsOutlook>(`/v1/spaces/${spaceId}/obligations`);
    const list = outlook.ok ? outlook.data.obligations : [];
    body = (
      <>
        <section className="card wide-card" aria-labelledby="commitments-title">
          <h2 id="commitments-title">{t.yourCommitments}</h2>
          {list.length === 0 ? (
            <p className="hint-text">{t.noCommitments}</p>
          ) : (
            <ul className="entries">
              {list.map((ob) => (
                <li key={ob.id} className="entry-row">
                  <span className="person-name">{ob.payee}</span>
                  <span className="num entry-amount">{money(ob.amountMinor)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <ObligationForm spaceId={spaceId} accounts={accounts} currency={space.functionalCurrency} today={today} locale={locale} m={m.obligations} names={m.accountNames} />
      </>
    );
  } else {
    // AC-11.1: the figure exists, and is explained.
    const available = await apiGet<AvailableMoney>(`/v1/spaces/${spaceId}/available-money?horizon=month`);
    body = (
      <>
        {available.ok && (
          <AvailablePanel
            money={available.data}
            spaceLabel={space.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[space.kind]} · ${space.name ?? ''}`}
            locale={locale}
            m={m.available}
          />
        )}
        <p className="hint-text">{t.explained}</p>
        <Link href="/inicio" className="btn btn-primary btn-block">
          {t.toHome}
        </Link>
        <Link href="/bienvenida?otro=1" className="btn btn-ghost btn-block">
          {t.another}
        </Link>
      </>
    );
  }

  // The reason for the steps, live: what the figure is so far, and what never counts in it.
  const preview = step !== 'done' ? await apiGet<AvailableMoney>(`/v1/spaces/${spaceId}/available-money?horizon=month`) : null;

  return (
    <div className="dash">
      {head(o.stepNumber, t.stepNames[step], t.help[step])}
      <div className="setup-layout">
        <div className="setup-main">
          {body}
          {step !== 'done' && <StepNav next={next} back={back} nextLabel={next === 'done' ? t.finish : t.continue} skip={step === 'income'} m={t} />}
        </div>
        {preview?.ok && (
          <aside className="setup-aside" aria-labelledby="preview-title">
            <div className="setup-preview on-deep">
              <h2 id="preview-title">{t.previewTitle}</h2>
              <p className="setup-preview-figure num">{money(preview.data.totalMinor)}</p>
              <dl className="setup-preview-lines">
                {preview.data.components.map((c) => (
                  <div key={c.key}>
                    <dt>{m.available.components[c.key]}</dt>
                    <dd className="num">{c.connected ? `${c.sign === -1 && c.amountMinor !== '0' ? '−' : ''}${money(c.amountMinor)}` : m.available.notConnected}</dd>
                  </div>
                ))}
              </dl>
              <p className="setup-preview-note">{t.previewNote}</p>
            </div>
            <div className="card setup-excluded">
              <h2>{m.available.excludedTitle}</h2>
              <ul>
                {(['savings', 'credit_cards', 'expected_income'] as const).map((k) => (
                  <li key={k}>
                    <strong>{m.available.excluded[k]}.</strong> {m.available.excludedHelp[k]}
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
