import Link from 'next/link';
import { redirect } from 'next/navigation';
import { BillForm } from '@/components/BillForm';
import type { StockView } from '@/lib/inventory';
import { InvoicePayment } from '@/components/InvoicePayment';
import { format, MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { PurchasesMonth, SupplierView } from '@/lib/purchases';
import { currentItbisRates } from '@/lib/itbis';
import type { RuleSet } from '@/lib/rules';
import { apiGet, apiGetPublic, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-044 / FR-089: what the business bought on credit this month, and what it has paid. */
export default async function PurchasesPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.purchases;
  const [detail, itbisRes] = await Promise.all([apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`), apiGetPublic<{ ruleSets: RuleSet[] }>('/v1/rule-sets?domain=itbis')]);
  // Quick win: today's ITBIS rates, for the form's preview; the server draws its own.
  const itbisRates = itbisRes.ok ? currentItbisRates(itbisRes.data.ruleSets) : null;
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [monthRes, suppliersRes, accountsRes, stockRes] = await Promise.all([
    apiGet<PurchasesMonth>(`/v1/spaces/${spaceId}/bills`),
    apiGet<{ suppliers: SupplierView[] }>(`/v1/spaces/${spaceId}/suppliers`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<StockView>(`/v1/spaces/${spaceId}/items`),
  ]);
  if (!monthRes.ok || !suppliersRes.ok || !accountsRes.ok || !stockRes.ok) redirect('/inicio');
  const month = monthRes.data;
  const accounts = accountsRes.data.accounts;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const monthName = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month.month}-01T00:00:00Z`),
  );
  const payFrom = accounts.filter((a) => a.moneyKind && !a.isGroup && !a.archived);
  const categories = accounts.filter((a) => a.type === 'expense' && !a.isGroup && !a.archived && a.templateKey !== 'cash_over_short');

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
          <section className="card wide-card" aria-labelledby="purchases-month-title">
            <h2 id="purchases-month-title">{format(t.month, { month: monthName })}</h2>
            <dl className="income-compare">
              <div>
                <dt>{t.billed}</dt>
                <dd className="num">{money(month.billedMinor)}</dd>
              </div>
              <div>
                <dt>{t.paid}</dt>
                <dd className="num">{money(month.paidMinor)}</dd>
              </div>
            </dl>
            <p className="hint-text">{t.splitHelp}</p>
          </section>
          <section className="card wide-card" aria-labelledby="bills-title">
            <div className="card-head">
              <h2 id="bills-title">{t.listTitle}</h2>
              <Link href="/proveedores" className="btn btn-ghost btn-small">
                {t.suppliersLink}
              </Link>
            </div>
            {month.bills.length === 0 ? (
              <p className="hint-text">{t.empty}</p>
            ) : (
              <ul className="entries">
                {month.bills.map((b) => (
                  <li key={b.id} className="entry-row sale-row">
                    <span className="entry-main">
                      <span className="person-name">
                        {b.supplierName}
                        <span className={`tag ${b.state === 'paid' ? 'tag-blue' : 'tag-orange'}`}>{t.states[b.state]}</span>
                      </span>
                      <span className="hint-text">
                        {day(b.billedOn)}
                        {b.reference && ` · ${b.reference}`}
                        {b.ncf && ` (${m.ncf.kinds[b.ncf.kind]})`}
                        {` · ${format(t.due, { date: day(b.dueOn) })}`}
                        {` · ${b.lines.map((l) => l.description).join(', ')}`}
                      </span>
                    </span>
                    <span className="num entry-amount">
                      {money(b.totalMinor)}
                      {b.itbisMinor !== '0' && <span className="hint-text block">{format(m.itbis.within, { amount: money(b.itbisMinor) })}</span>}
                      {b.outstandingMinor !== '0' && b.outstandingMinor !== b.totalMinor && <span className="hint-text block">{format(t.left, { amount: money(b.outstandingMinor) })}</span>}
                    </span>
                    {permissions.canPost && b.outstandingMinor !== '0' && (
                      <span className="expected-actions sale-pay">
                        <InvoicePayment
                          spaceId={spaceId}
                          saleId={b.id}
                          path={`/v1/spaces/${spaceId}/bills/${b.id}/payments`}
                          allowDiscount={false}
                          reference={b.reference ?? b.supplierName}
                          outstandingMinor={b.outstandingMinor}
                          money={payFrom}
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
        </div>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <BillForm
              spaceId={spaceId}
              suppliers={suppliersRes.data.suppliers}
              categories={categories}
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
