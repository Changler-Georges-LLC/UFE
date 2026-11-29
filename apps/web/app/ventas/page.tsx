import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ControlsCard } from '@/components/ControlsCard';
import { InvoicePayment } from '@/components/InvoicePayment';
import { SaleForm } from '@/components/SaleForm';
import { format, MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { StockView } from '@/lib/inventory';
import type { TillDayView } from '@/lib/till';
import type { ControlsView, CustomerView, SalesMonth } from '@/lib/sales';
import { currentItbisRates } from '@/lib/itbis';
import type { RuleSet } from '@/lib/rules';
import type { TaxProfileSummary } from '@/lib/tax-profile';
import { apiGet, apiGetPublic, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-041 / FR-085: a business's sales this month — revenue, and how much of it is money already. */
export default async function SalesPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.sales;

  const [detail, itbisRes] = await Promise.all([apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`), apiGetPublic<{ ruleSets: RuleSet[] }>('/v1/rule-sets?domain=itbis')]);
  // Quick win: today's ITBIS rates, for the form's preview; the server draws its own.
  const itbisRates = itbisRes.ok ? currentItbisRates(itbisRes.data.ruleSets) : null;
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [monthRes, customersRes, accountsRes, controlsRes, stockRes, tillRes, taxRes] = await Promise.all([
    apiGet<SalesMonth>(`/v1/spaces/${spaceId}/sales`),
    apiGet<{ customers: CustomerView[] }>(`/v1/spaces/${spaceId}/customers`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<ControlsView>(`/v1/spaces/${spaceId}/controls`),
    apiGet<StockView>(`/v1/spaces/${spaceId}/items`),
    apiGet<{ till: TillDayView }>(`/v1/spaces/${spaceId}/till`),
    apiGet<{ tax: TaxProfileSummary }>(`/v1/spaces/${spaceId}/tax-profile`),
  ]);
  if (!monthRes.ok || !customersRes.ok || !accountsRes.ok || !controlsRes.ok || !stockRes.ok) redirect('/inicio');
  const month = monthRes.data;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const monthName = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month.month}-01T00:00:00Z`),
  );
  const controls = controlsRes.data;
  // Amounts are formatted here, on the server, so the card stays a thin client component.
  const controlMoney: Record<string, string> = Object.fromEntries([
    ...controls.controls.map((c) => [c.control, money(c.ledgerMinor)]),
    ...controls.incidents.flatMap((i) => [
      [`i:${i.id}:l`, money(i.ledgerMinor)],
      [`i:${i.id}:o`, money(i.openItemsMinor)],
    ]),
  ]);
  const controlsCard = <ControlsCard spaceId={spaceId} view={controls} money={controlMoney} canPost={permissions.canPost} m={m.controls} />;
  const moneyAccounts = accountsRes.data.accounts.filter((a) => a.moneyKind && a.moneyKind !== 'credit_card' && !a.isGroup && !a.archived);

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
        <Link href="/ventas/e-cf">{m.ecf.salesLink}</Link>
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          {/* US-046: a drift blocks every posting, so it comes first. */}
          {controls.blocked && controlsCard}
          {/* US-051: today's till, beside today's sales — a shortfall is seen the day it happens. */}
          {tillRes.ok && (
            <section className="card wide-card" aria-labelledby="till-card-title">
              <div className="card-head">
                <h2 id="till-card-title">{m.till.card.title}</h2>
                <span className={`tag ${tillRes.data.till.status === 'balanced' ? 'tag-blue' : tillRes.data.till.status === 'not_counted' ? '' : 'tag-orange'}`}>
                  {m.till.status[tillRes.data.till.status]}
                </span>
              </div>
              <p className="hint-text">
                {m.till.expected}: <span className="num">{money(tillRes.data.till.expectedMinor)}</span>
                {tillRes.data.till.counts.length > 0 && tillRes.data.till.counts.at(-1)!.varianceMinor !== '0' && (
                  <span className="budget-over"> · {format(m.till.varianceRow, { amount: money(tillRes.data.till.counts.at(-1)!.varianceMinor) })}</span>
                )}
              </p>
              <Link href="/cuadre" className="btn btn-ghost btn-small">
                {m.till.card.open}
              </Link>
            </section>
          )}
          {/* FR-085: revenue is not cash — the split is the point. */}
          <section className="card wide-card" aria-labelledby="sales-month-title">
            <h2 id="sales-month-title">{format(t.month, { month: monthName })}</h2>
            <dl className="income-compare sales-split">
              <div>
                <dt>{t.revenue}</dt>
                <dd className="num">{money(month.revenueMinor)}</dd>
              </div>
              <div>
                <dt>{t.cash}</dt>
                <dd className="num">{money(month.cashMinor)}</dd>
              </div>
              <div>
                <dt>{t.credit}</dt>
                <dd className="num">{money(month.creditMinor)}</dd>
              </div>
            </dl>
            <p className="hint-text">{t.splitHelp}</p>
          </section>
          <section className="card wide-card" aria-labelledby="sales-list-title">
            <div className="card-head">
              <h2 id="sales-list-title">{t.listTitle}</h2>
              <span className="expected-actions">
                <Link href="/cobros" className="btn btn-ghost btn-small">
                  {t.ageingLink}
                </Link>
                <Link href="/clientes" className="btn btn-ghost btn-small">
                  {t.customersLink}
                </Link>
              </span>
            </div>
            {month.sales.length === 0 ? (
              <p className="hint-text">{t.empty}</p>
            ) : (
              <ul className="entries">
                {month.sales.map((s) => (
                  <li key={s.id} className="entry-row sale-row">
                    <span className="entry-main">
                      <span className="person-name">
                        {s.reference}
                        <span className={`tag ${s.kind === 'credit' ? 'tag-orange' : 'tag-blue'}`}>{t.kinds[s.kind]}</span>
                        {s.ncf && <span className="tag">{m.ncf.kinds[s.ncf.kind]}</span>}
                        {s.kind === 'credit' && <span className="tag">{t.states[s.state]}</span>}
                      </span>
                      <span className="hint-text">
                        {day(s.soldOn)}
                        {s.customerName && ` · ${s.customerName}`}
                        {s.dueOn && ` · ${format(t.due, { date: day(s.dueOn) })}`}
                        {` · ${s.lines.map((l) => l.description).join(', ')}`}
                      </span>
                      {/* US-047 / FR-096: the cost of the goods sold, its own entry. */}
                      {s.costOfGoodsMinor && <span className="hint-text block">{format(t.costOfGoods, { amount: money(s.costOfGoodsMinor) })}</span>}
                      {/* US-045 / AC-08.7: a written-off invoice stays in the history, with its reason. */}
                      {s.writeOff && (
                        <span className="hint-text block budget-over">
                          {format(m.writeOff.history, { date: day(s.writeOff.writtenOffOn), amount: money(s.writeOff.amountMinor), reason: m.writeOff.reasons[s.writeOff.reason] })}
                          {s.writeOff.note && ` · ${s.writeOff.note}`}
                        </span>
                      )}
                      {/* US-042 / FR-087: what is left on an invoice after what was received. */}
                      {s.kind === 'credit' && s.payments.length > 0 && (
                        <span className="hint-text block">
                          {format(t.received, { amount: money(String(s.payments.reduce((sum, p) => sum + BigInt(p.amountMinor), 0n))) })}
                          {s.payments.some((p) => p.discountMinor !== '0') &&
                            ` · ${format(t.discounted, { amount: money(String(s.payments.reduce((sum, p) => sum + BigInt(p.discountMinor), 0n))) })}`}
                        </span>
                      )}
                    </span>
                    <span className="num entry-amount">
                      {money(s.totalMinor)}
                      {s.itbisMinor !== '0' && <span className="hint-text block">{format(m.itbis.within, { amount: money(s.itbisMinor) })}</span>}
                      {s.outstandingMinor !== '0' && s.outstandingMinor !== s.totalMinor && <span className="hint-text block">{format(t.left, { amount: money(s.outstandingMinor) })}</span>}
                    </span>
                    {permissions.canPost && s.outstandingMinor !== '0' && (
                      <span className="expected-actions sale-pay">
                        <InvoicePayment
                          spaceId={spaceId}
                          saleId={s.id}
                          reference={s.reference}
                          outstandingMinor={s.outstandingMinor}
                          money={moneyAccounts}
                          currency={space.functionalCurrency}
                          today={today}
                          locale={locale}
                          m={t.payment}
                          names={m.accountNames}
                        />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {!controls.blocked && controlsCard}
        </div>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            {/* E16 / US-086: ITBIS is charged only with a confirmed tax profile in force. */}
            {taxRes.ok && taxRes.data.tax.readiness.status !== 'ready' && (
              <p className="notice notice-info" role="note">
                {m.taxProfile.readiness.salesNote} <Link href="/perfil-fiscal">{m.taxProfile.readiness.salesLink}</Link>
              </p>
            )}
            <SaleForm
              spaceId={spaceId}
              customers={customersRes.data.customers}
              money={moneyAccounts}
              currency={space.functionalCurrency}
              today={today}
              locale={locale}
              m={t}
              names={m.accountNames}
              items={stockRes.data.items}
              itbisRates={itbisRates}
              mi={m.itbis}
            />
          </div>
        )}
      </div>
    </div>
  );
}
