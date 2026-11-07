import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CustomerForm } from '@/components/CustomerForm';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { CustomerView } from '@/lib/sales';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-041 / FR-083: who the business sells to on credit, what each owes, and their terms. */
export default async function CustomersPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.customers;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const res = await apiGet<{ customers: CustomerView[] }>(`/v1/spaces/${spaceId}/customers`);
  if (!res.ok) redirect('/inicio');
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/ventas" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <div className="dash-grid">
        <section className="card wide-card" aria-labelledby="customers-title">
          <h2 id="customers-title">{t.listTitle}</h2>
          {res.data.customers.length === 0 ? (
            <p className="hint-text">{t.empty}</p>
          ) : (
            <ul className="entries">
              {res.data.customers.map((c) => (
                <li key={c.id} className="entry-row">
                  <span className="entry-main">
                    <span className="person-name">
                      {c.name}
                      {c.archived && <span className="tag">{t.archived}</span>}
                    </span>
                    <span className="hint-text">
                      {c.taxId && `${c.taxId.length === 9 ? 'RNC' : 'Cédula'} ${c.taxId} · `}
                      {format(t.terms, { days: String(c.creditTermsDays) })}
                      {` · ${format(t.invoices, { count: String(c.invoiceCount) })}`}
                    </span>
                  </span>
                  <span className={`num entry-amount ${c.openMinor !== '0' ? 'budget-over' : ''}`}>{money(c.openMinor)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <CustomerForm spaceId={spaceId} m={t.form} />
          </div>
        )}
      </div>
    </div>
  );
}
