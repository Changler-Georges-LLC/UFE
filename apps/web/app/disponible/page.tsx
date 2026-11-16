import Link from 'next/link';
import { redirect } from 'next/navigation';
import { HoldsPanel } from '@/components/HoldsPanel';
import { type AvailableMoney, type ComponentAccount, horizonFromParam, type HoldView } from '@/lib/available';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/** FR-033: available money opened up — every component, every account, every hold, and what is left out. */
export default async function AvailableDetailPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const horizon = horizonFromParam((await searchParams).horizonte);
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const a = m.available;

  const [moneyRes, holdsRes, detail] = await Promise.all([
    apiGet<AvailableMoney>(`/v1/spaces/${spaceId}/available-money?horizon=${horizon}`),
    apiGet<{ holds: HoldView[] }>(`/v1/spaces/${spaceId}/holds`),
    apiGet<{ space: SpaceSummary; permissions: { canPost: boolean } }>(`/v1/spaces/${spaceId}`),
  ]);
  if (!moneyRes.ok || !detail.ok) redirect('/inicio');
  const money = moneyRes.data;
  const fmt = (minor: string) => formatMinor(minor, money.currency, locale);
  const dates = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const day = (iso: string) => dates.format(new Date(`${iso}T00:00:00Z`));
  const accountRow = (acc: ComponentAccount) => (
    <li key={acc.id}>
      <Link href={`/libro/cuentas/${acc.id}`} className="account-link">
        <span>{accountName({ name: acc.name, templateKey: acc.templateKey, code: '' }, m.accountNames)}</span>
        <span className="num">{fmt(acc.balanceMinor)}</span>
      </Link>
    </li>
  );

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {a.back}
        </Link>
        <h1>{a.detailTitle}</h1>
        <p className="num big-figure">{fmt(money.totalMinor)}</p>
      </div>

      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="components-title">
            <h2 id="components-title">{a.label}</h2>
            {money.components.map((c) => (
              <div key={c.key} className="account-group">
                <h3>
                  <span className="account-link">
                    <span>
                      {c.sign === 1 ? '+' : '−'} {a.components[c.key]}
                    </span>
                    <span className="num">{fmt(c.amountMinor)}</span>
                  </span>
                </h3>
                {c.agreements && c.agreements.length > 0 && (
                  <ul className="accounts">
                    {c.agreements.map((ag) => (
                      <li key={ag.id}>
                        <Link href="/deudas" className="account-link">
                          <span>
                            {format(ag.direction === 'i_owe' ? m.informal.availableOwe : m.informal.availableOwed, { person: ag.counterparty })}{' '}
                            <span className="hint-text">· {ag.promisedOn}</span>
                          </span>
                          <span className="num">{fmt(ag.outstandingMinor)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                {c.bills && c.bills.length > 0 && (
                  <ul className="accounts">
                    {c.bills.map((bill) => (
                      <li key={bill.id}>
                        <Link href="/compras" className="account-link">
                          <span>
                            {bill.supplierName}
                            {bill.reference && ` · ${bill.reference}`} <span className="hint-text">· {bill.dueOn}</span>
                          </span>
                          <span className="num">{fmt(bill.outstandingMinor)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                {c.invoices && c.invoices.length > 0 && (
                  <ul className="accounts">
                    {c.invoices.map((inv) => (
                      <li key={inv.id}>
                        <Link href="/ventas" className="account-link">
                          <span>
                            {inv.reference}
                            {inv.customerName && ` · ${inv.customerName}`} <span className="hint-text">· {inv.dueOn}</span>
                          </span>
                          <span className="num">{fmt(inv.outstandingMinor)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                {!c.connected ? (
                  <p className="hint-text">{a.notConnected}</p>
                ) : c.accounts ? (
                  c.accounts.length ? <ul className="accounts">{c.accounts.map(accountRow)}</ul> : <p className="hint-text">{a.empty}</p>
                ) : c.obligations ? (
                  c.obligations.length ? (
                    <ul className="accounts">
                      {c.obligations.map((i) => (
                        <li key={`${i.obligationId}:${i.scheduledOn}`}>
                          <Link href="/compromisos" className="account-link">
                            <span>
                              {i.payee} <span className="hint-text">· {i.dueOn}</span>
                            </span>
                            <span className="num">{fmt(i.amountMinor)}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : c.agreements?.length ? null : (
                    <p className="hint-text">{a.empty}</p>
                  )
                ) : c.holds ? (
                  c.holds.length ? (
                    <ul className="accounts">
                      {c.holds.map((h) => (
                        <li key={h.id}>
                          <span className="account-link">
                            <span>{h.name}</span>
                            <span className="num">{fmt(h.amountMinor)}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="hint-text">{a.empty}</p>
                  )
                ) : null}
              </div>
            ))}
          </section>

          <section className="card wide-card" aria-labelledby="excluded-title">
            <h2 id="excluded-title">{a.excludedTitle}</h2>
            {money.excluded.map((e) => (
              <div key={e.key} className="account-group">
                <h3>
                  <span className="account-link">
                    <span>{a.excluded[e.key]}</span>
                    <span className="num">{fmt(e.amountMinor)}</span>
                  </span>
                </h3>
                <p className="hint-text">{a.excludedHelp[e.key]}</p>
                {e.accounts.length > 0 && <ul className="accounts">{e.accounts.map(accountRow)}</ul>}
              </div>
            ))}
          </section>
        </div>

        <HoldsPanel
          spaceId={spaceId}
          currency={money.currency}
          today={money.asOf}
          holds={holdsRes.ok ? holdsRes.data.holds : []}
          canEdit={detail.data.permissions.canPost}
          locale={locale}
          m={a.holds}
        />
      </div>
      <p className="hint-text">
        {money.confidence.level === 'partial' && a.partial}{' '}
        {money.through ? format(a.period, { from: day(money.asOf), to: day(money.through) }) : a.periodOpen}
      </p>
    </div>
  );
}
