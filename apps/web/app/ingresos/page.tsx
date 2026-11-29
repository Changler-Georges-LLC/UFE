import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ExpectedForm } from '@/components/ExpectedForm';
import { ExpectedPanel } from '@/components/ExpectedPanel';
import { IncomeForm } from '@/components/IncomeForm';
import { IncomeMonthsPanel } from '@/components/IncomeMonthsPanel';
import { PayslipForm } from '@/components/PayslipForm';
import {
  DEDUCTION_TYPES,
  type IncomeMonths,
  type IncomeOutlook,
  type IncomeRecordView,
  includeOneOffFromParam,
  type ChristmasEstimate,
  type PayslipYear,
  TAB_PARAM,
  tabFromParam,
  yearFromParam,
} from '@/lib/income';
import { format, type Messages, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/** How far ahead "what you expect" looks. */
const EXPECTED_DAYS = 60;

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * US-017 / US-018: record a salary from its payslip or income from any other source, see this
 * month against a typical one, where income comes from, and the year's salaries with what was deducted.
 */
export default async function IncomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.income;

  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const head = (
    <div className="page-head">
      <Link href="/inicio" className="back-link">
        {t.back}
      </Link>
      <h1>{t.title}</h1>
      <p className="hint-text">{t.lead}</p>
    </div>
  );
  if (space.kind !== 'personal') {
    return (
      <div className="dash">
        {head}
        <div className="notice notice-info">{t.personalOnly}</div>
      </div>
    );
  }

  // "Today" and "this year" in the space's own time zone, not the server's.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const thisYear = Number(today.slice(0, 4));
  const params = await searchParams;
  const year = yearFromParam(params.anio, thisYear);
  const tab = tabFromParam(params.tipo);
  const includeOneOff = includeOneOffFromParam(params.unicos);
  const [yearRes, accountsRes, monthsRes, recentRes, outlookRes, christmasRes] = await Promise.all([
    apiGet<PayslipYear>(`/v1/spaces/${spaceId}/payslips?year=${year}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<IncomeMonths>(`/v1/spaces/${spaceId}/income/months?months=12${includeOneOff ? '&include=non_recurring' : ''}`),
    apiGet<{ income: IncomeRecordView[] }>(`/v1/spaces/${spaceId}/income?limit=10`),
    apiGet<IncomeOutlook>(`/v1/spaces/${spaceId}/expected-income?days=${EXPECTED_DAYS}`),
    apiGet<{ christmas: ChristmasEstimate }>(`/v1/spaces/${spaceId}/payslips/christmas?year=${year}`),
  ]);
  if (!yearRes.ok || !accountsRes.ok || !monthsRes.ok) redirect('/inicio');
  const recent = recentRes.ok ? recentRes.data.income : [];
  // Links keep the other choices on the page as they are.
  const href = (change: Record<string, string | null>) => {
    const q = new URLSearchParams();
    const state: Record<string, string | null> = {
      tipo: TAB_PARAM[tab],
      unicos: includeOneOff ? '1' : null,
      anio: year === thisYear ? null : String(year),
      ...change,
    };
    for (const [k, v] of Object.entries(state)) if (v) q.set(k, v);
    const qs = q.toString();
    return qs ? `/ingresos?${qs}` : '/ingresos';
  };
  const { payslips, totals } = yearRes.data;
  const accounts = accountsRes.data.accounts;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const dateFmt = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const y = t.year;

  return (
    <div className="dash">
      {head}
      <div className="dash-grid">
        <div className="stack-lg">
          <IncomeMonthsPanel
            data={monthsRes.data}
            currency={space.functionalCurrency}
            locale={locale}
            m={t.months}
            toggleHref={href({ unicos: includeOneOff ? null : '1' })}
          />

          {outlookRes.ok && (
            <ExpectedPanel
              spaceId={spaceId}
              currency={space.functionalCurrency}
              locale={locale}
              outlook={outlookRes.data}
              accounts={accounts}
              days={EXPECTED_DAYS}
              canEdit={permissions.canPost}
              m={t.expected}
              names={m.accountNames}
            />
          )}

          {permissions.canPost && (
            <div className="form-column">
              <nav className="mode-tabs" aria-label={t.title}>
                <Link href={href({ tipo: null })} aria-current={tab === 'payslip' ? 'page' : undefined}>
                  {t.tabs.payslip}
                </Link>
                <Link href={href({ tipo: 'otro' })} aria-current={tab === 'other' ? 'page' : undefined}>
                  {t.tabs.other}
                </Link>
                <Link href={href({ tipo: 'esperado' })} aria-current={tab === 'expected' ? 'page' : undefined}>
                  {t.tabs.expected}
                </Link>
              </nav>
              {tab === 'expected' ? (
                <ExpectedForm
                  spaceId={spaceId}
                  currency={space.functionalCurrency}
                  accounts={accounts}
                  today={today}
                  locale={locale}
                  m={t.expected.form}
                  names={m.accountNames}
                />
              ) : tab === 'other' ? (
                <IncomeForm
                  spaceId={spaceId}
                  currency={space.functionalCurrency}
                  accounts={accounts}
                  today={today}
                  locale={locale}
                  m={t.other}
                  payslipM={t.payslip}
                  names={m.accountNames}
                />
              ) : (
                <PayslipForm
                  spaceId={spaceId}
                  currency={space.functionalCurrency}
                  accounts={accounts}
                  today={today}
                  locale={locale}
                  m={t.payslip}
                  names={m.accountNames}
                />
              )}
            </div>
          )}

          {recent.length > 0 && (
            <section className="card wide-card" aria-labelledby="recent-title">
              <h2 id="recent-title">{t.recent.title}</h2>
              <ul className="entries">
                {recent.map((r) => (
                  <li key={r.id} className={`entry-row ${r.reversalEntryId ? 'is-reversed' : ''}`}>
                    <span className="entry-main">
                      <span className="person-name">
                        {r.source}
                        {r.reliability === 'non_recurring' && <span className="tag tag-orange">{t.recent.oneOff}</span>}
                        {r.reversalEntryId && <span className="tag">{t.recent.reversed}</span>}
                      </span>
                      <span className="hint-text">
                        {dateFmt.format(new Date(`${r.receivedOn}T00:00:00Z`))}
                        {byId.get(r.categoryAccountId) && ` · ${accountName(byId.get(r.categoryAccountId)!, m.accountNames)}`}
                        {r.note && ` · ${r.note}`}
                      </span>
                    </span>
                    <span className="num entry-amount">{money(r.amountMinor)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {payslips.length > 0 && (
            <ul className="payslips">
              {payslips.map((p) => {
                const deposit = byId.get(p.depositAccountId);
                return (
                  <li key={p.id} className={`card payslip ${p.reversalEntryId ? 'is-reversed' : ''}`}>
                    <div className="payslip-head">
                      <span className="person-name">{p.employer}</span>
                      <span className="hint-text">
                        {dateFmt.format(new Date(`${p.payDate}T00:00:00Z`))}
                        {deposit && ` · ${accountName(deposit, m.accountNames)}`}
                      </span>
                      {p.kind === 'christmas_salary' && <span className="tag tag-blue">{t.payslip.christmasTag}</span>}
                      {p.reversalEntryId && <span className="tag">{y.reversed}</span>}
                    </div>
                    {/* AC-04.1: gross, deductions and net, all three visible. */}
                    <dl className="payslip-sum">
                      <div>
                        <dt>{t.payslip.grossLabel}</dt>
                        <dd className="num">{money(p.grossMinor)}</dd>
                      </div>
                      {p.deductions.map((d) => (
                        <div key={d.lineNo} className="payslip-deduction">
                          <dt>
                            − {d.name} <span className="hint-text">· {t.payslip.types[d.type]}</span>
                          </dt>
                          <dd className="num">{money(d.amountMinor)}</dd>
                        </div>
                      ))}
                      <div className="payslip-net">
                        <dt>= {t.payslip.netLabel}</dt>
                        <dd className="num">{money(p.netMinor)}</dd>
                      </div>
                    </dl>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="stack-lg">
          <section className="card" aria-labelledby="sources-title">
            <h2 id="sources-title">{t.sources.title}</h2>
            <p className="hint-text">{format(t.sources.window, { count: '12' })}</p>
            {monthsRes.data.sources.length === 0 ? (
              <p className="hint-text">{t.sources.empty}</p>
            ) : (
              <ul className="accounts income-sources">
                {monthsRes.data.sources.map((src) => (
                  <li key={src.source}>
                    <span className="account-link">
                      <span>
                        {src.source}
                        <span className="hint-text">
                          {' · '}
                          {src.count === 1 ? t.sources.paymentsOne : format(t.sources.payments, { count: String(src.count) })}
                          {src.nonRecurringMinor !== '0' && ` · ${format(t.sources.oneOff, { amount: money(src.nonRecurringMinor) })}`}
                        </span>
                      </span>
                      <span className="num">{money(src.totalMinor)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card" aria-labelledby="year-title">
            <div className="card-head">
              <h2 id="year-title">{format(y.title, { year: String(year) })}</h2>
              <Link href={href({ anio: String(year - 1) })} className="btn btn-ghost btn-small">
                {format(y.previous, { year: String(year - 1) })}
              </Link>
            </div>
            {payslips.length === 0 ? (
              <p className="hint-text">{format(y.empty, { year: String(year) })}</p>
            ) : (
              <>
                <p className="hint-text">{totals.count === 1 ? y.countOne : format(y.count, { count: String(totals.count) })}</p>
                <dl className="payslip-sum payslip-totals">
                  <div>
                    <dt>{y.gross}</dt>
                    <dd className="num">{money(totals.grossMinor)}</dd>
                  </div>
                  <div>
                    <dt>{y.deductions}</dt>
                    <dd className="num">{money(totals.deductionsMinor)}</dd>
                  </div>
                  <div>
                    <dt>{y.net}</dt>
                    <dd className="num">{money(totals.netMinor)}</dd>
                  </div>
                  {totals.christmasGrossMinor !== '0' && (
                    <>
                      <div>
                        <dt>{y.salaryGross}</dt>
                        <dd className="num">{money(totals.salaryGrossMinor)}</dd>
                      </div>
                      <div>
                        <dt>{y.christmasGross}</dt>
                        <dd className="num">{money(totals.christmasGrossMinor)}</dd>
                      </div>
                    </>
                  )}
                </dl>
                <h3 className="subhead">{y.byType}</h3>
                <ul className="accounts">
                  {DEDUCTION_TYPES.map((type) => (
                    <li key={type}>
                      <span className="account-link">
                        <span>{t.payslip.types[type]}</span>
                        <span className="num">{money(totals.byType[type])}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          {/* Quick win: the Regalía the year's recorded salary earns. */}
          <ChristmasCard res={christmasRes} year={year} t={t.christmas} money={money} dateFmt={dateFmt} />
        </div>
      </div>
    </div>
  );
}

function ChristmasCard({
  res,
  year,
  t,
  money,
  dateFmt,
}: {
  res: { ok: true; data: { christmas: ChristmasEstimate } } | { ok: false };
  year: number;
  t: Messages['income']['christmas'];
  money: (minor: string) => string;
  dateFmt: Intl.DateTimeFormat;
}) {
  if (!res.ok) {
    return (
      <section className="card" aria-labelledby="christmas-title">
        <h2 id="christmas-title">{format(t.title, { year: String(year) })}</h2>
        <p className="hint-text">{format(t.unavailable, { year: String(year) })}</p>
      </section>
    );
  }
  const c = res.data.christmas;
  return (
    <section className="card" aria-labelledby="christmas-title">
      <h2 id="christmas-title">{format(t.title, { year: String(year) })}</h2>
      <dl className="payslip-sum payslip-totals">
        <div className="payslip-net">
          <dt>{t.estimate}</dt>
          <dd className="num">{money(c.estimateMinor)}</dd>
        </div>
        <div>
          <dt>{t.earned}</dt>
          <dd className="num">{money(c.earnedMinor)}</dd>
        </div>
        <div>
          <dt>{t.received}</dt>
          <dd className="num">{money(c.receivedMinor)}</dd>
        </div>
      </dl>
      <p>{format(t.payBy, { date: dateFmt.format(new Date(`${c.payBy}T00:00:00Z`)) })}</p>
      <p className="hint-text">
        {t.basis} {c.isrExemptCapMinimumWages === null ? t.exemptAll : format(t.exemptCap, { n: String(c.isrExemptCapMinimumWages) })}
      </p>
      {!c.ruleSet.signed && (
        <p className="hint-text">
          {t.unsigned} <Link href={`/reglas/${c.ruleSet.id}`}>{c.ruleSet.title}</Link>
        </p>
      )}
    </section>
  );
}
