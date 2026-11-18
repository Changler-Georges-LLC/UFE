import { formatTaxId } from '@ufe/shared';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ContributionActions, EmployeeControls, EmployeeForm, PayrollRunForm, RunActions } from '@/components/PayrollForms';
import { format, type Messages, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import type { ContributionMonth, EmployeeView, PayrollCostSummary, PayrollRunView } from '@/lib/payroll';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * E20 / US-097: a business's employees and payroll. Every run is drawn from the TSS and ISR rule sets in
 * force on its pay date, and each payslip names the version that produced it; what an employee costs the
 * business stands apart from what they take home (US-099).
 */
export default async function PayrollPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const t = MESSAGES[locale].payroll;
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
  if (space.kind !== 'business') {
    return (
      <div className="dash">
        {head}
        <p className="notice notice-info">{t.businessOnly}</p>
      </div>
    );
  }
  const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone, year: 'numeric' }).format(new Date()));
  const [employeesRes, runsRes, costRes, contributionsRes, accountsRes] = await Promise.all([
    apiGet<{ employees: EmployeeView[] }>(`/v1/spaces/${spaceId}/employees`),
    apiGet<{ runs: PayrollRunView[] }>(`/v1/spaces/${spaceId}/payroll-runs`),
    apiGet<{ cost: PayrollCostSummary }>(`/v1/spaces/${spaceId}/payroll-cost?year=${year}`),
    apiGet<{ months: ContributionMonth[] }>(`/v1/spaces/${spaceId}/payroll-contributions?year=${year}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  if (!employeesRes.ok || !runsRes.ok) redirect('/inicio');
  const people = employeesRes.data.employees;
  const runs = runsRes.data.runs;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const money = (minor: string) => formatMinor(minor, 'DOP', locale);
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const ledger = accountsRes.ok ? accountsRes.data.accounts : [];
  const names = MESSAGES[locale].accountNames;
  const nameOf = new Map(ledger.map((a) => [a.id, accountName(a, names)]));
  // The TSS is paid from the register or the bank.
  const payers = ledger.filter((a) => (a.moneyKind === 'cash' || a.moneyKind === 'bank') && !a.isGroup && !a.archived).map((a) => ({ id: a.id, label: accountName(a, names) }));
  const month = (period: string) => new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${period}-01T00:00:00Z`));

  return (
    <div className="dash">
      {head}
      {runs.some((r) => !r.signed) || runs.length === 0 ? (
        <p className="notice notice-error" role="note">
          {t.estimate}
        </p>
      ) : null}
      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="runs-title">
            <h2 id="runs-title">{t.runs}</h2>
            {runs.length === 0 ? (
              <p className="hint-text">{t.noRuns}</p>
            ) : (
              <div className="stack-lg">
                {runs.map((r) => (
                  <article key={r.id} className="payroll-run" aria-labelledby={`run-${r.id}`}>
                    <div className="card-head">
                      <h3 id={`run-${r.id}`} className="subhead">
                        {r.part ? format(t.runQuincena, { period: month(r.period), part: String(r.part) }) : format(t.runTitle, { period: month(r.period) })}
                      </h3>
                      <span className={`tag ${r.status === 'finalised' ? 'tag-green' : 'tag-orange'}`}>{t.status[r.status]}</span>
                    </div>
                    <p className="hint-text">
                      {format(t.payDay, { date: day(r.payDate) })} ·{' '}
                      {format(t.rules, { tss: r.tss.title, tssV: String(r.tss.version), isr: r.isr.title, isrV: String(r.isr.version) })}{' '}
                      <Link href={`/reglas/${r.tss.id}`}>TSS</Link> · <Link href={`/reglas/${r.isr.id}`}>ISR</Link>
                    </p>
                    {/* US-099: what employees take home and what the business pays, never one figure. */}
                    <dl className="payslip-sum payslip-totals">
                      <div>
                        <dt>{t.totals.gross}</dt>
                        <dd className="num">{money(r.grossMinor)}</dd>
                      </div>
                      <div>
                        <dt>{t.totals.deductions}</dt>
                        <dd className="num">{money(r.employeeDeductionsMinor)}</dd>
                      </div>
                      <div className="payslip-net">
                        <dt>{t.totals.net}</dt>
                        <dd className="num">{money(r.netMinor)}</dd>
                      </div>
                      <div>
                        <dt>{t.totals.employer}</dt>
                        <dd className="num">{money(r.employerContributionsMinor)}</dd>
                      </div>
                      <div className="payslip-net">
                        <dt>{t.totals.cost}</dt>
                        <dd className="num">{money(r.employerCostMinor)}</dd>
                      </div>
                    </dl>
                    <ul className="entries">
                      {r.payslips.map((p) => (
                        <li key={p.id} className="entry-row payroll-slip">
                          <span className="entry-main">
                            <Link href={`/nomina/volantes/${p.id}`} className="person-name">
                              {p.employee.name}
                            </Link>
                            <span className="hint-text">
                              {t.slip.gross} {money(p.grossMinor)} · {t.slip.sfs} {money(p.sfsEmployeeMinor)} · {t.slip.afp} {money(p.afpEmployeeMinor)} · {t.slip.isr} {money(p.isrMinor)}
                            </span>
                            <span className="hint-text">
                              {t.slip.employer} {money((BigInt(p.sfsEmployerMinor) + BigInt(p.afpEmployerMinor)).toString())} · {t.slip.cost} {money(p.employerCostMinor)}
                            </span>
                          </span>
                          <span className="num entry-amount">
                            <span className="hint-text block">{t.slip.net}</span>
                            {money(p.netMinor)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {r.status === 'draft' && permissions.canPost && <RunActions spaceId={spaceId} runId={r.id} m={t} />}
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* US-099 / FR-212: what employees took home, and apart from it, what it cost. */}
          {costRes.ok && <CostCard c={costRes.data.cost} t={t.cost} money={money} month={month} />}

          {/* US-100 / FR-213, FR-218: each month's TSS — paid, and apart from paid, confirmed. */}
          {contributionsRes.ok && (
            <section className="card wide-card" aria-labelledby="tss-title">
              <h2 id="tss-title">{format(t.contributions.title, { year: String(year) })}</h2>
              <p className="hint-text">{t.contributions.lead}</p>
              <p className="hint-text">{t.contributions.affiliation}</p>
              {contributionsRes.data.months.length === 0 ? (
                <p className="hint-text">{format(t.contributions.none, { year: String(year) })}</p>
              ) : (
                <div className="stack-lg">
                  {contributionsRes.data.months.map((c) => (
                    <ContributionMonthView key={c.period} c={c} t={t.contributions} money={money} day={day} month={month} account={(id) => nameOf.get(id) ?? ''}>
                      {permissions.canPost && <ContributionActions spaceId={spaceId} period={c.period} status={c.status} accounts={payers} today={today} locale={locale} m={t} />}
                    </ContributionMonthView>
                  ))}
                </div>
              )}
            </section>
          )}

          <section className="card wide-card" aria-labelledby="employees-title">
            <h2 id="employees-title">{t.employees}</h2>
            {people.length === 0 ? (
              <p className="hint-text">{t.noEmployees}</p>
            ) : (
              <ul className="entries">
                {people.map((e) => (
                  <li key={e.id} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">{e.name}</span>
                      <span className="hint-text">
                        {e.taxId ? `${formatTaxId(e.taxId)} · ` : ''}
                        {format(t.since, { date: day(e.startedOn) })}
                        {e.terms.length > 1 ? ` · ${format(t.termsCount, { n: String(e.terms.length - 1) })}` : ''}
                      </span>
                      {e.endedOn && <span className="hint-text">{format(t.left, { date: day(e.endedOn) })}</span>}
                      {!e.endedOn && permissions.canPost && <EmployeeControls spaceId={spaceId} employeeId={e.id} name={e.name} today={today} locale={locale} m={t} />}
                    </span>
                    {e.current && (
                      <span className="num entry-amount">
                        {format(t.salary, { amount: money(e.current.monthlySalaryMinor) })}
                        <span className="hint-text block">{t.frequencies[e.current.frequency]}</span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <PayrollRunForm spaceId={spaceId} today={today} m={t} />
            <EmployeeForm spaceId={spaceId} today={today} locale={locale} m={t} />
          </div>
        )}
      </div>
    </div>
  );
}

function CostCard({ c, t, money, month }: { c: PayrollCostSummary; t: Messages['payroll']['cost']; money: (minor: string) => string; month: (period: string) => string }) {
  const y = String(c.year);
  return (
    <section className="card wide-card" aria-labelledby="cost-title">
      <h2 id="cost-title">{format(t.title, { year: y })}</h2>
      <p className="hint-text">{t.lead}</p>
      {c.months.length === 0 ? (
        <p className="hint-text">{format(t.none, { year: y })}</p>
      ) : (
        <>
          <dl className="payslip-sum payslip-totals">
            <div className="payslip-net">
              <dt>{t.net}</dt>
              <dd className="num">{money(c.totals.netMinor)}</dd>
            </div>
            <div>
              <dt>{t.withheld}</dt>
              <dd className="num">{money(c.totals.employeeDeductionsMinor)}</dd>
            </div>
            <div>
              <dt>{t.employer}</dt>
              <dd className="num">{money(c.totals.employerContributionsMinor)}</dd>
            </div>
            <div className="payslip-net">
              <dt>{t.cost}</dt>
              <dd className="num">{money(c.totals.employerCostMinor)}</dd>
            </div>
          </dl>
          {c.totals.costPerHundredNetMinor && <p>{format(t.ratio, { amount: money(c.totals.costPerHundredNetMinor) })}</p>}
          <h3 className="subhead">{t.byMonth}</h3>
          <ul className="entries">
            {c.months.map((m) => (
              <li key={m.period} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{month(m.period)}</span>
                  <span className="hint-text">{format(t.line, { net: money(m.netMinor), cost: money(m.employerCostMinor) })}</span>
                </span>
              </li>
            ))}
          </ul>
          <h3 className="subhead">{t.byEmployee}</h3>
          <ul className="entries">
            {c.employees.map((e) => (
              <li key={e.id} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{e.name}</span>
                  <span className="hint-text">{format(t.line, { net: money(e.netMinor), cost: money(e.employerCostMinor) })}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {c.draftsLeftOut > 0 && <p className="hint-text">{format(t.drafts, { n: String(c.draftsLeftOut) })}</p>}
    </section>
  );
}

const CONTRIBUTION_TAG = { owed: 'tag-orange', unconfirmed: 'tag-orange', confirmed: 'tag-green' } as const;

function ContributionMonthView({
  c,
  t,
  money,
  day,
  month,
  account,
  children,
}: {
  c: ContributionMonth;
  t: Messages['payroll']['contributions'];
  money: (minor: string) => string;
  day: (iso: string) => string;
  month: (period: string) => string;
  account: (id: string) => string;
  children: React.ReactNode;
}) {
  const difference = c.confirmation ? BigInt(c.confirmation.differenceMinor) : 0n;
  return (
    <article className="payroll-run" aria-labelledby={`tss-${c.period}`}>
      <div className="card-head">
        <h3 id={`tss-${c.period}`} className="subhead">
          {month(c.period)}
        </h3>
        <span className={`tag ${CONTRIBUTION_TAG[c.status]}`}>{t.status[c.status]}</span>
      </div>
      <p>{format(t.owed, { amount: money(c.owedMinor), employee: money(c.employeeShareMinor), employer: money(c.employerShareMinor) })}</p>
      {c.payment && <p className="hint-text">{format(t.paid, { date: day(c.payment.paidOn), account: account(c.payment.account.id), amount: money(c.payment.amountMinor) })}</p>}
      {c.payment && BigInt(c.outstandingMinor) > 0n && <p className="notice notice-info">{format(t.outstanding, { amount: money(c.outstandingMinor) })}</p>}
      {c.confirmation && <p className="hint-text">{format(t.confirmed, { reference: c.confirmation.reference, date: day(c.confirmation.confirmedOn), amount: money(c.confirmation.amountMinor) })}</p>}
      {difference !== 0n && <p className="notice notice-error">{format(t.difference, { amount: money((difference < 0n ? -difference : difference).toString()) })}</p>}
      {c.conflicts.length > 0 && (
        <div className="notice notice-error" role="note">
          <p>{t.conflicts}</p>
          <ul>
            {c.conflicts.map((x) => (
              <li key={x.id}>{format(t.conflict, { reference: x.reference, date: day(x.confirmedOn), amount: money(x.amountMinor) })}</li>
            ))}
          </ul>
        </div>
      )}
      <ul className="entries">
        {c.employees.map((e) => (
          <li key={e.id} className="entry-row">
            <span className="entry-main">
              <span className="person-name">{e.name}</span>
              <span className="hint-text">{format(t.employeeLine, { employee: money(e.employeeShareMinor), employer: money(e.employerShareMinor) })}</span>
            </span>
          </li>
        ))}
      </ul>
      {children}
    </article>
  );
}
