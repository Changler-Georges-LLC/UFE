import Link from 'next/link';
import { redirect } from 'next/navigation';
import { PayslipForm } from '@/components/PayslipForm';
import { DEDUCTION_TYPES, type PayslipYear, yearFromParam } from '@/lib/income';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-017: record a salary from its payslip, and see the year's salaries with what was deducted. */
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
  const year = yearFromParam((await searchParams).anio, thisYear);
  const [yearRes, accountsRes] = await Promise.all([
    apiGet<PayslipYear>(`/v1/spaces/${spaceId}/payslips?year=${year}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  if (!yearRes.ok || !accountsRes.ok) redirect('/inicio');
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
          {permissions.canPost && (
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

        <section className="card" aria-labelledby="year-title">
          <div className="card-head">
            <h2 id="year-title">{format(y.title, { year: String(year) })}</h2>
            <Link href={`/ingresos?anio=${year - 1}`} className="btn btn-ghost btn-small">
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
      </div>
    </div>
  );
}
