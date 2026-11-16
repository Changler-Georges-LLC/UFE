import Link from 'next/link';
import { redirect } from 'next/navigation';
import { LandedCostForm } from '@/components/LandedCostForm';
import { format, MESSAGES } from '@/lib/i18n';
import type { LandedCostView, PurchaseView } from '@/lib/landed-cost';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** E28 / US-123 / FR-284, AC-28.2: freight, duty and insurance in the cost of the goods they brought in. */
export default async function LandedCostPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.landedCost;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [viewRes, accountsRes] = await Promise.all([
    apiGet<{ purchases: PurchaseView[]; landedCosts: LandedCostView[] }>(`/v1/spaces/${spaceId}/landed-costs`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  if (!viewRes.ok) redirect('/inicio');
  const { purchases, landedCosts } = viewRes.data;
  const money = (accountsRes.ok ? accountsRes.data.accounts : []).filter((a) => a.moneyKind && !a.isGroup && !a.archived && (a.currency ?? space.functionalCurrency) === space.functionalCurrency);
  const amount = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());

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
          <section className="card wide-card" aria-labelledby="landed-title">
            <h2 id="landed-title">{t.historyTitle}</h2>
            {landedCosts.length === 0 ? (
              <p className="hint-text">{t.empty}</p>
            ) : (
              <ul className="entries">
                {landedCosts.map((l) => (
                  <li key={l.id} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">
                        {format(t.historyRow, { date: day(l.landedOn), total: amount(l.totalChargesMinor), basis: t.bases[l.basis] })}
                        {l.reference && <span className="tag">{l.reference}</span>}
                      </span>
                      {l.charges.map((c) => (
                        <span key={c.lineNo} className="hint-text">
                          {c.description}: {amount(c.amountMinor)}
                        </span>
                      ))}
                      {l.allocations.map((a) => (
                        <span key={a.purchaseId} className="hint-text">
                          → {format(t.share, { item: a.itemName, amount: amount(a.allocatedMinor) })}
                        </span>
                      ))}
                      <Link href={`/libro/asientos/${l.entryId}`}>{t.entry}</Link>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card wide-card" aria-labelledby="purchases-title">
            <h2 id="purchases-title">{t.purchasesTitle}</h2>
            <ul className="entries">
              {purchases.map((p) => (
                <li key={p.id} className="entry-row">
                  <span className="entry-main">
                    <span className="person-name">{format(t.purchase, { item: p.itemName, quantity: p.quantity, unit: p.unit, date: day(p.movedOn) })}</span>
                    <span className="hint-text">
                      {format(t.purchaseValue, { value: amount(p.valueMinor) })}
                      {p.landedMinor !== '0' && ` · ${format(t.landed, { amount: amount(p.landedMinor) })}`}
                    </span>
                    {!p.eligible && <span className="hint-text">{t.notEligible}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
        {permissions.canPost && purchases.some((p) => p.eligible) && (
          <div className="stack-lg">
            <LandedCostForm spaceId={spaceId} purchases={purchases} money={money} currency={space.functionalCurrency} locale={locale} today={today} m={t} names={m.accountNames} />
          </div>
        )}
      </div>
    </div>
  );
}
