import Link from 'next/link';
import { redirect } from 'next/navigation';
import { DebtForm, RepayDebt } from '@/components/DebtControls';
import { AgreementForm, AgreementRow } from '@/components/InformalControls';
import { PayoffPlanPanel } from '@/components/PayoffPlanPanel';
import { bpsToPercent, type DebtView, type PayoffPlan, principalShare } from '@/lib/debts';
import { format, MESSAGES } from '@/lib/i18n';
import { type AgreementView, byDirection } from '@/lib/informal';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor, parseAmountToMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-024: each debt with its rate, and every payment split into what lowered it and what was interest. */
export default async function DebtsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.debts;

  const [detail, accountsRes, debtsRes, informalRes] = await Promise.all([
    apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ debts: DebtView[] }>(`/v1/spaces/${spaceId}/debts`),
    apiGet<{ agreements: AgreementView[] }>(`/v1/spaces/${spaceId}/informal`),
  ]);
  if (!detail.ok || !accountsRes.ok || !debtsRes.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const accounts = accountsRes.data.accounts;
  const list = debtsRes.data.debts;
  const people = byDirection(informalRes.ok ? informalRes.data.agreements : []);
  const ti = m.informal;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const dates = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const day = (iso: string) => dates.format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());

  // US-025: the payoff comparison, for the monthly budget in `?presupuesto=` (the payments alone when absent).
  const raw = (await searchParams).presupuesto;
  const budgetInput = typeof raw === 'string' ? raw : '';
  const budgetMinor = budgetInput ? parseAmountToMinor(budgetInput, locale, space.functionalCurrency) : null;
  let planError: string | null = budgetInput && !budgetMinor ? t.plan.errors.amount : null;
  let planRes = await apiGet<PayoffPlan>(`/v1/spaces/${spaceId}/debts/plan${budgetMinor ? `?monthlyBudgetMinor=${budgetMinor}` : ''}`);
  if (!planRes.ok && budgetMinor) {
    // Below the payments: say so, and show the plan for the payments alone.
    planRes = await apiGet<PayoffPlan>(`/v1/spaces/${spaceId}/debts/plan`);
    if (planRes.ok) planError = format(t.plan.errors.below, { amount: money(planRes.data.minimumsMinor) });
  }
  const plan = planRes.ok ? planRes.data : null;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>

      <div className="dash-grid">
        <div className="stack-lg">
          {plan && plan.debts.length > 0 ? (
            <PayoffPlanPanel
              plan={plan}
              budgetInput={budgetInput || formatMinor(plan.monthlyBudgetMinor, space.functionalCurrency, locale).replace(/[^\d.,]/g, '')}
              error={planError}
              currency={space.functionalCurrency}
              locale={locale}
              m={t.plan}
              tr={m.treatments}
            />
          ) : (
            list.length > 0 && (
              <section className="card wide-card">
                <p className="hint-text">{t.plan.empty}</p>
              </section>
            )
          )}
          {list.length === 0 && (
            <section className="card wide-card">
              <p className="hint-text">{t.empty}</p>
            </section>
          )}
          {list.map((d) => {
            const share = principalShare(d.paid);
            const paidOff = d.outstandingMinor === '0';
            return (
              <section key={d.id} className="card wide-card debt-card" aria-labelledby={`debt-${d.id}`}>
                <div className="card-head">
                  <h2 id={`debt-${d.id}`}>{d.lender}</h2>
                  <span className="tag">{format(t.rate, { rate: bpsToPercent(d.annualRateBps, locale) })}</span>
                </div>
                <p className="hint-text">
                  {format(t.from, { date: day(d.startsOn) })}
                  {d.termMonths && ` · ${format(t.term, { months: String(d.termMonths) })}`}
                </p>
                <dl className="income-compare">
                  <div>
                    <dt>{t.owed}</dt>
                    <dd className="num">{paidOff ? t.paidOff : money(d.outstandingMinor)}</dd>
                  </div>
                  {d.nextInstalment && (
                    <div>
                      <dt>{format(t.nextInstalment, { date: day(d.nextInstalment.dueOn) })}</dt>
                      <dd className="num">{money(d.nextInstalment.amountMinor)}</dd>
                    </div>
                  )}
                </dl>
                {/* FR-053: of everything paid, what lowered the debt and what was interest. */}
                {d.paid.count > 0 ? (
                  <>
                    <span className="debt-split" role="img" aria-label={format(t.paidSoFar, { principal: money(d.paid.principalMinor), interest: money(d.paid.interestMinor) })}>
                      <span className="debt-split-principal" style={{ width: `${share}%` }} />
                    </span>
                    <p className="hint-text">{format(t.paidSoFar, { principal: money(d.paid.principalMinor), interest: money(d.paid.interestMinor) })}</p>
                  </>
                ) : (
                  <p className="hint-text">{t.paidNothing}</p>
                )}
                {d.nextSplit && d.minimumPaymentMinor && (
                  <p className="debt-next">
                    {format(t.nextSplit, {
                      payment: money(d.minimumPaymentMinor),
                      interest: money(d.nextSplit.interestMinor),
                      principal: money(d.nextSplit.principalMinor),
                    })}
                  </p>
                )}
                {permissions.canPost && !paidOff && (
                  <RepayDebt
                    spaceId={spaceId}
                    debt={d}
                    accounts={accounts}
                    currency={space.functionalCurrency}
                    today={today}
                    locale={locale}
                    m={t}
                    names={m.accountNames}
                  />
                )}
                {d.repayments.length > 0 && (
                  <>
                    <h3 className="subhead">{t.repaymentsTitle}</h3>
                    <ul className="entries">
                      {d.repayments.map((r) => (
                        <li key={r.id} className={`entry-row ${r.reversalEntryId ? 'is-reversed' : ''}`}>
                          <span className="entry-main">
                            <span className="person-name">
                              {day(r.paidOn)}
                              {r.reversalEntryId && <span className="tag">{t.reversed}</span>}
                            </span>
                            <span className="hint-text">
                              {format(t.repaymentLine, { principal: money(r.principalMinor), interest: money(r.interestMinor) })}
                              {r.feeMinor !== '0' && format(t.fee, { fee: money(r.feeMinor) })}
                            </span>
                          </span>
                          <span className="num entry-amount">{money(r.totalMinor)}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
            );
          })}

          {/* US-026: money between people, both ways. */}
          <section className="card wide-card" aria-labelledby="people-title">
            <h2 id="people-title">{ti.title}</h2>
            <p className="hint-text">{ti.lead}</p>
            {([
              ['iOwe', people.iOwe],
              ['owedToMe', people.owedToMe],
            ] as const).map(([key, rows]) => (
              <div key={key}>
                <h3 className="subhead">{ti[key]}</h3>
                {rows.length === 0 ? (
                  <p className="hint-text">{ti.none}</p>
                ) : (
                  <ul className="entries">
                    {rows.map((a) => (
                      <AgreementRow
                        key={a.id}
                        spaceId={spaceId}
                        agreement={a}
                        accounts={accounts}
                        currency={space.functionalCurrency}
                        today={today}
                        locale={locale}
                        canEdit={permissions.canPost}
                        m={ti}
                        names={m.accountNames}
                      />
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </section>
        </div>

        <div className="stack-lg side-stack">
        {permissions.canPost && (
          <DebtForm
            spaceId={spaceId}
            accounts={accounts}
            currency={space.functionalCurrency}
            today={today}
            locale={locale}
            m={t}
            names={m.accountNames}
          />
        )}
        {permissions.canPost && (
          <AgreementForm
            spaceId={spaceId}
            accounts={accounts}
            currency={space.functionalCurrency}
            today={today}
            locale={locale}
            m={ti}
            names={m.accountNames}
          />
        )}
        </div>
      </div>
    </div>
  );
}
