import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArchiveLocation, CountForm, NewLocationForm, ReceiveTransfer, ResolveLine, TransferForm } from '@/components/LocationForms';
import { format, MESSAGES } from '@/lib/i18n';
import type { LocationsView } from '@/lib/locations';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * E28 / FR-285–FR-287, AC-28.3: where the stock is — each location's quantity and value, what is in
 * transit, and a total that is always their sum; transfers that move no value; counts whose every
 * variance is adjusted or carried with a reason.
 */
export default async function LocationsPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.locations;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const res = await apiGet<LocationsView>(`/v1/spaces/${spaceId}/stock-locations`);
  if (!res.ok) redirect('/inicio');
  const view = res.data;
  const nameOf = new Map(view.locations.map((l) => [l.id, l.name ?? t.main]));
  const places = view.locations.filter((l) => !l.archived).map((l) => ({ id: l.id, name: l.name ?? t.main }));
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const stocked = view.items.map((i) => ({ id: i.itemId, name: i.name, unit: i.unit }));

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inventario" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          {/* AC-28.3: each location's value, what is in transit, and the total they add up to. */}
          <section className="card wide-card" aria-labelledby="totals-title">
            <h2 id="totals-title">{t.totalsTitle}</h2>
            <ul className="entries">
              {view.totals.byLocation.map((b) => {
                const loc = view.locations.find((l) => l.id === b.locationId)!;
                return (
                  <li key={b.locationId} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">{nameOf.get(b.locationId)}</span>
                      {permissions.canPost && !loc.isDefault && !loc.archived && <ArchiveLocation spaceId={spaceId} locationId={loc.id} m={t} />}
                    </span>
                    <span className="num entry-amount">{money(b.valueMinor)}</span>
                  </li>
                );
              })}
            </ul>
            {view.totals.inTransitMinor !== '0' && <p className="hint-text">{format(t.inTransitLine, { value: money(view.totals.inTransitMinor) })}</p>}
            <p className="person-name">{format(t.totalAll, { value: money(view.totals.totalMinor) })}</p>
          </section>
          <section className="card wide-card" aria-labelledby="items-title">
            <h2 id="items-title">{t.itemsTitle}</h2>
            {view.items.length === 0 ? (
              <p className="hint-text">{t.noItems}</p>
            ) : (
              <ul className="entries">
                {view.items.map((i) => (
                  <li key={i.itemId} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">{i.name}</span>
                      {i.byLocation.map((b) => (
                        <span key={b.locationId} className="hint-text">
                          {format(t.itemAt, { location: nameOf.get(b.locationId) ?? '—', quantity: b.quantity, value: money(b.valueMinor) })}
                        </span>
                      ))}
                      {i.inTransit.quantity !== '0' && <span className="hint-text">{format(t.itemTransit, { quantity: i.inTransit.quantity, value: money(i.inTransit.valueMinor) })}</span>}
                      <span className="hint-text">{format(t.itemTotal, { quantity: i.totalQuantity, unit: i.unit, value: money(i.totalValueMinor) })}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card wide-card" aria-labelledby="transfers-title">
            <h2 id="transfers-title">{t.transfersTitle}</h2>
            {view.transfers.length === 0 ? (
              <p className="hint-text">{t.noTransfers}</p>
            ) : (
              <ul className="entries">
                {view.transfers.map((tr) => (
                  <li key={tr.id} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">
                        {format(t.transferRow, { item: tr.itemName, quantity: tr.quantity, unit: tr.unit, from: nameOf.get(tr.fromLocationId) ?? '—', to: nameOf.get(tr.toLocationId) ?? '—' })}{' '}
                        <span className="tag">{t.states[tr.state]}</span>
                      </span>
                      <span className="hint-text">
                        {format(t.sent, { date: day(tr.sentOn) })}
                        {tr.receivedOn ? ` · ${format(t.received, { date: day(tr.receivedOn) })}` : ''}
                      </span>
                      {permissions.canPost && tr.state === 'in_transit' && <ReceiveTransfer spaceId={spaceId} transferId={tr.id} m={t} />}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {/* FR-287: every variance adjusted or carried with a reason — an open count says so. */}
          <section className="card wide-card" aria-labelledby="counts-title">
            <h2 id="counts-title">{t.countsTitle}</h2>
            {view.counts.length === 0 ? (
              <p className="hint-text">{t.noCounts}</p>
            ) : (
              <ul className="entries">
                {view.counts.map((c) => (
                  <li key={c.id} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">
                        {format(t.countRow, { location: nameOf.get(c.locationId) ?? '—', date: day(c.countedOn) })} <span className="tag">{c.open ? t.countOpen : t.countDone}</span>
                      </span>
                      {c.lines.map((l) => (
                        <span key={l.itemId} className="stack">
                          <span className={l.resolution ? 'hint-text' : 'hint-text budget-over'}>
                            {format(t.countLine, { item: l.itemName, expected: l.expected, counted: l.counted, variance: l.variance })}
                            {l.resolution && ` · ${t.resolutions[l.resolution]}`}
                          </span>
                          {l.reason && <span className="hint-text">{format(t.carriedReason, { reason: l.reason })}</span>}
                          {permissions.canPost && !l.resolution && <ResolveLine spaceId={spaceId} countId={c.id} itemId={l.itemId} m={t} />}
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        {permissions.canPost && (
          <div className="stack-lg">
            {places.length > 1 && stocked.length > 0 && <TransferForm spaceId={spaceId} places={places} items={stocked} today={today} m={t} />}
            {stocked.length > 0 && <CountForm spaceId={spaceId} places={places} items={stocked} m={t} />}
            <NewLocationForm spaceId={spaceId} m={t} />
          </div>
        )}
      </div>
    </div>
  );
}
