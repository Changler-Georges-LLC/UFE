import Link from 'next/link';
import { redirect } from 'next/navigation';
import { EditRecord } from '@/components/EditRecord';
import { ItemForm } from '@/components/ItemForm';
import { StockAdjustmentControl } from '@/components/StockAdjustmentControl';
import { StockPurchaseControl } from '@/components/StockPurchaseControl';
import { format, MESSAGES } from '@/lib/i18n';
import type { StockView } from '@/lib/inventory';
import type { LocationsView } from '@/lib/locations';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-047 / FR-095, FR-098: what the business stocks, what is on hand, and what it cost — and how that was worked out. */
export default async function InventoryPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.inventory;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [stockRes, accountsRes, locationsRes] = await Promise.all([
    apiGet<StockView>(`/v1/spaces/${spaceId}/items`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<LocationsView>(`/v1/spaces/${spaceId}/stock-locations`),
  ]);
  // FR-285: where stock can arrive — the main location first, by the reader's own word for it.
  const locations = (locationsRes.ok ? locationsRes.data.locations : []).filter((l) => !l.archived).map((l) => ({ id: l.id, name: l.name ?? m.locations.main }));
  if (!stockRes.ok || !accountsRes.ok) redirect('/inicio');
  const stock = stockRes.data;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const shrinkage = accountsRes.data.accounts.find((a) => a.templateKey === 'inventory_shrinkage');
  const moneyAccounts = accountsRes.data.accounts.filter((a) => a.moneyKind && a.moneyKind !== 'credit_card' && !a.isGroup && !a.archived);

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
          {/* FR-098: a value never appears without its method and the date of its costs. */}
          <section className="card wide-card" aria-labelledby="stock-value-title">
            <h2 id="stock-value-title">{t.valueTitle}</h2>
            <p className="big-figure num">{money(stock.valueMinor)}</p>
            {/* FR-282: the value names its method — or, by class, each item names its own — and the date of its costs. */}
            <p className="hint-text">
              {stock.costsAsOf ? format(t.method, { method: t.methods[stock.method], date: day(stock.costsAsOf) }) : format(t.methodNone, { method: t.methods[stock.method] })}
            </p>
            <span className="confirm-actions">
              <Link href="/valuacion" className="btn btn-ghost btn-small">
                {t.valuationLink}
              </Link>
              <Link href="/costos-de-importacion" className="btn btn-ghost btn-small">
                {t.landedLink}
              </Link>
              <Link href="/ubicaciones" className="btn btn-ghost btn-small">
                {t.locationsLink}
              </Link>
            </span>
            {/* US-048: shrinkage is visible, never absorbed into the cost of what was sold. */}
            {shrinkage && shrinkage.balanceMinor !== '0' && <p className="hint-text budget-over">{format(t.shrinkage, { amount: money(shrinkage.balanceMinor) })}</p>}
          </section>
          <section className="card wide-card" aria-labelledby="items-title">
            <div className="card-head">
              <h2 id="items-title">{t.listTitle}</h2>
              <span className="expected-actions">
                <Link href="/compras" className="btn btn-ghost btn-small">
                  {t.billsLink}
                </Link>
              </span>
            </div>
            {stock.items.length === 0 ? (
              <p className="hint-text">{t.empty}</p>
            ) : (
              <ul className="entries">
                {stock.items.map((i) => (
                  <li key={i.id} className="entry-row sale-row">
                    <span className="entry-main">
                      <span className="person-name">
                        {i.name}
                        {i.kind === 'service' && <span className="tag">{t.service}</span>}
                        {i.archived && <span className="tag">{t.archived}</span>}
                      </span>
                      <span className="hint-text">
                        {i.kind === 'tracked' && format(t.onHand, { quantity: i.onHandQuantity ?? '0', unit: i.unit })}
                        {i.kind === 'tracked' && i.onHandQuantity !== '0' && ` · ${format(t.average, { amount: money(i.averageCostMinor ?? '0'), unit: i.unit })}`}
                        {i.kind === 'tracked' && stock.method === 'mixed' && i.method && ` · ${t.methodsShort[i.method]}`}
                        {i.kind === 'tracked' && ' · '}
                        {format(t.price, { amount: money(i.priceMinor), unit: i.unit })}
                      </span>
                    </span>
                    <span className="num entry-amount">{i.kind === 'tracked' ? money(i.valueMinor ?? '0') : '—'}</span>
                    {permissions.canPost && i.kind === 'tracked' && !i.archived && (
                      <span className="expected-actions sale-pay">
                        <StockPurchaseControl
                          spaceId={spaceId}
                          item={i}
                          money={moneyAccounts}
                          currency={space.functionalCurrency}
                          today={today}
                          locale={locale}
                          m={t.purchase}
                          names={m.accountNames}
                          locations={locations}
                        />
                        <StockAdjustmentControl spaceId={spaceId} item={i} today={today} m={t.adjust} reasons={t.reasons} />
                      </span>
                    )}
                    {permissions.canPost && (
                      <span className="expected-actions sale-pay">
                        <EditRecord
                          path={`/v1/spaces/${spaceId}/items/${i.id}`}
                          label={i.name}
                          archived={i.archived}
                          currency={space.functionalCurrency}
                          locale={locale}
                          m={m.edit}
                          fields={[
                            { name: 'name', key: 'name', kind: 'text', value: i.name, max: 120 },
                            { name: 'unit', key: 'unit', kind: 'text', value: i.unit, max: 30 },
                            { name: 'cost', key: 'costMinor', kind: 'money', value: i.costMinor },
                            { name: 'price', key: 'priceMinor', kind: 'money', value: i.priceMinor },
                          ]}
                        />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {stock.adjustments.length > 0 && (
            <section className="card wide-card" aria-labelledby="adjustments-title">
              <h2 id="adjustments-title">{t.adjustments.title}</h2>
              <ul className="entries">
                {stock.adjustments.map((a) => (
                  <li key={a.id} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">{a.itemName}</span>
                      <span className="hint-text">
                        {format(t.adjustments.line, { date: day(a.movedOn), quantity: a.quantity, unit: a.unit, reason: t.reasons[a.reason] })}
                        {a.note && ` · ${a.note}`}
                      </span>
                    </span>
                    <span className="num entry-amount">{money(a.valueMinor)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <ItemForm spaceId={spaceId} currency={space.functionalCurrency} locale={locale} m={t.form} />
          </div>
        )}
      </div>
    </div>
  );
}
