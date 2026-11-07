import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CustomerForm } from '@/components/CustomerForm';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { SupplierView } from '@/lib/purchases';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-044 / FR-084: who the business buys from on credit, what it owes each, and their terms. */
export default async function SuppliersPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.suppliers;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const res = await apiGet<{ suppliers: SupplierView[] }>(`/v1/spaces/${spaceId}/suppliers`);
  if (!res.ok) redirect('/inicio');
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/compras" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <div className="dash-grid">
        <section className="card wide-card" aria-labelledby="suppliers-title">
          <h2 id="suppliers-title">{t.listTitle}</h2>
          {res.data.suppliers.length === 0 ? (
            <p className="hint-text">{t.empty}</p>
          ) : (
            <ul className="entries">
              {res.data.suppliers.map((s) => (
                <li key={s.id} className="entry-row">
                  <span className="entry-main">
                    <span className="person-name">
                      {s.name}
                      {s.archived && <span className="tag">{m.customers.archived}</span>}
                    </span>
                    <span className="hint-text">
                      {s.taxId && `${s.taxId.length === 9 ? 'RNC' : 'Cédula'} ${s.taxId} · `}
                      {format(t.terms, { days: String(s.paymentTermsDays) })}
                      {` · ${format(t.bills, { count: String(s.billCount) })}`}
                    </span>
                  </span>
                  <span className={`num entry-amount ${s.owedMinor !== '0' ? 'budget-over' : ''}`}>{money(s.owedMinor)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <CustomerForm spaceId={spaceId} m={t.form} kind="supplier" />
          </div>
        )}
      </div>
    </div>
  );
}
