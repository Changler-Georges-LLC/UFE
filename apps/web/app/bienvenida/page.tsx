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

  const steps = (current: number) => (
    <ol className="onboarding-steps" aria-label={format(t.progress, { n: String(current), total: String(total) })}>
      {ONBOARDING_STEPS.map((s, i) => (
        <li key={s} className={`tag ${i + 1 === current ? 'tag-blue' : ''}`} aria-current={i + 1 === current ? 'step' : undefined}>
          {i + 1}. {t.stepNames[s]}
        </li>
      ))}
    </ol>
  );
  const head = (current: number) => (
    <div className="page-head">
      <h1>{t.title}</h1>
      <p className="hint-text">{t.lead}</p>
      <p className="hint-text">{format(t.progress, { n: String(current), total: String(total) })}</p>
      {steps(current)}
    </div>
  );

  // Step one — or again, when asked, to set up another space once one is done.
  const another = (await searchParams).otro === '1';
  const finished = o.status === 'completed' && !another;
  if ((o.status !== 'in_progress' && !finished) || !o.spaceId || !o.step) {
    return (
      <div className="dash">
        {head(1)}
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

  return (
    <div className="dash">
      {head(o.stepNumber)}
      <div className="stack-lg">
        <section className="card wide-card" aria-labelledby="step-title">
          <h2 id="step-title">{t.stepNames[step]}</h2>
          <p className="hint-text">{t.help[step]}</p>
        </section>
        {body}
        {step !== 'done' && <StepNav next={next} back={back} nextLabel={next === 'done' ? t.finish : t.continue} skip={step === 'income'} m={t} />}
      </div>
    </div>
  );
}
