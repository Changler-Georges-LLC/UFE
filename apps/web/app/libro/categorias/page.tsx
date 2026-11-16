import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CategoryRow, NewCategoryForm } from '@/components/CategoryControls';
import { MESSAGES } from '@/lib/i18n';
import { accountName, categoryGroups, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canManageAccounts: boolean };
}

/** DEV-027 / FR-045: the space's categories — add, rename, merge, archive; never delete one with entries. */
export default async function CategoriesPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.categories;

  const [detail, accountsRes] = await Promise.all([
    apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  if (!detail.ok || !accountsRes.ok) redirect('/libro');
  const canManage = detail.data.permissions.canManageAccounts;
  const accounts = accountsRes.data.accounts;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const label = (a: LedgerAccount) => accountName(a, m.accountNames);
  const groups = categoryGroups(accounts);
  const options = (a: LedgerAccount) =>
    (a.type === 'expense' ? groups.expense : groups.income).filter((o) => o.id !== a.id).map((o) => ({ id: o.id, label: label(o) }));
  const row = (a: LedgerAccount) => (
    <CategoryRow
      key={a.id}
      spaceId={spaceId}
      category={a}
      label={label(a)}
      mergeOptions={options(a)}
      mergedIntoLabel={a.mergedIntoId && byId.get(a.mergedIntoId) ? label(byId.get(a.mergedIntoId)!) : null}
      canManage={canManage}
      m={t}
    />
  );

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/libro" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="expense-categories">
            <h2 id="expense-categories">{t.expense}</h2>
            <ul className="category-list">{groups.expense.map(row)}</ul>
          </section>
          <section className="card wide-card" aria-labelledby="income-categories">
            <h2 id="income-categories">{t.income}</h2>
            <ul className="category-list">{groups.income.map(row)}</ul>
          </section>
          {groups.archived.length > 0 && (
            <section className="card wide-card" aria-labelledby="archived-categories">
              <h2 id="archived-categories">{t.archivedTitle}</h2>
              <ul className="category-list">{groups.archived.map(row)}</ul>
            </section>
          )}
        </div>
        {canManage && <NewCategoryForm spaceId={spaceId} m={t} />}
      </div>
    </div>
  );
}
