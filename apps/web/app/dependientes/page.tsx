import Link from 'next/link';
import { redirect } from 'next/navigation';
import { DependentCard, DependentForm } from '@/components/DependentControls';
import { type DependentView, freeCategories } from '@/lib/dependents';
import { MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import { spendCategories } from '@/lib/spending';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-037 / FR-078: the true cost of each dependent, from the categories attributed to them. */
export default async function DependentsPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.dependents;

  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind === 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [accountsRes, dependentsRes] = await Promise.all([
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ month: string; dependents: DependentView[] }>(`/v1/spaces/${spaceId}/dependents`),
  ]);
  if (!accountsRes.ok || !dependentsRes.ok) redirect('/inicio');
  const categories = spendCategories(accountsRes.data.accounts);
  const list = dependentsRes.data.dependents;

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
          {list.length === 0 && (
            <section className="card wide-card">
              <p className="hint-text">{t.empty}</p>
            </section>
          )}
          {list.map((d) => (
            <DependentCard
              key={d.id}
              spaceId={spaceId}
              dependent={d}
              categories={categories}
              available={freeCategories(categories, list, d.id)}
              currency={space.functionalCurrency}
              locale={locale}
              canEdit={permissions.canPost}
              m={t}
              names={m.accountNames}
            />
          ))}
        </div>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <DependentForm spaceId={spaceId} available={freeCategories(categories, list)} m={t} names={m.accountNames} />
          </div>
        )}
      </div>
    </div>
  );
}
