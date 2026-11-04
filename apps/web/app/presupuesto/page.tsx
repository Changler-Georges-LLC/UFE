import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AddBudget, BudgetRow, CopyBudgets } from '@/components/BudgetControls';
import { type BudgetMonth, monthFromParam, shiftMonth } from '@/lib/budgets';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import { spendCategories } from '@/lib/spending';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-022: a month's budget by category against what was actually spent (AC-04.6). */
export default async function BudgetPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.budget;

  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const current = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date()).slice(0, 7);
  const month = monthFromParam((await searchParams).mes, current);
  const [budgetRes, accountsRes] = await Promise.all([
    apiGet<BudgetMonth>(`/v1/spaces/${spaceId}/budgets?month=${month}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  if (!budgetRes.ok || !accountsRes.ok) redirect('/inicio');
  const budget = budgetRes.data;
  const accounts = accountsRes.data.accounts;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const nameOf = (id: string) => {
    const a = byId.get(id);
    return a ? accountName(a, m.accountNames) : '—';
  };
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const monthName = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
  const remaining = BigInt(budget.totals.remainingMinor);
  const budgeted = new Set(budget.lines.map((l) => l.categoryAccountId));
  const addable = spendCategories(accounts).filter((a) => !budgeted.has(a.id));
  const f = t.figures;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{format(t.title, { month: monthName })}</h1>
        <p className="hint-text">{t.lead}</p>
        <nav className="month-nav" aria-label={format(t.title, { month: monthName })}>
          <Link href={`/presupuesto?mes=${shiftMonth(month, -1)}`} className="btn btn-ghost btn-small">
            ← {t.prev}
          </Link>
          <Link href={`/presupuesto?mes=${shiftMonth(month, 1)}`} className="btn btn-ghost btn-small">
            {t.next} →
          </Link>
        </nav>
      </div>

      <div className="dash-grid">
        <div className="stack-lg">
          {/* AC-04.6: budget, committed, discretionary and actual, each its own figure. */}
          <section className="card wide-card" aria-labelledby="budget-summary">
            <h2 id="budget-summary" className="visually-hidden">
              {format(t.title, { month: monthName })}
            </h2>
            <dl className="budget-figures">
              <div>
                <dt>{f.budget}</dt>
                <dd className="num">{money((BigInt(budget.totals.budgetMinor) + BigInt(budget.totals.carriedInMinor)).toString())}</dd>
              </div>
              <div className={budget.committed.connected ? '' : 'is-pending'}>
                <dt>{f.committed}</dt>
                <dd className="num">{money(budget.totals.committedMinor)}</dd>
              </div>
              <div>
                <dt>{f.discretionary}</dt>
                <dd className="num">{money(budget.totals.discretionaryMinor)}</dd>
              </div>
              <div>
                <dt>{f.actual}</dt>
                <dd className="num">{money(budget.totals.actualMinor)}</dd>
              </div>
              <div className={remaining < 0n ? 'is-over' : 'is-left'}>
                <dt>{remaining < 0n ? f.overspent : f.remaining}</dt>
                <dd className="num">{money((remaining < 0n ? -remaining : remaining).toString())}</dd>
              </div>
            </dl>
            {!budget.committed.connected && <p className="hint-text">{t.committedPending}</p>}
            {budget.totals.carriedInMinor !== '0' && <p className="hint-text">{format(t.carried, { amount: money(budget.totals.carriedInMinor) })}</p>}
          </section>

          <section className="card wide-card" aria-labelledby="budget-lines">
            <h2 id="budget-lines">{f.budget}</h2>
            {budget.lines.length === 0 && <p className="hint-text">{t.empty}</p>}
            {/* Nothing set yet this month (lines may still exist from money carried in). */}
            {permissions.canPost && budget.totals.budgetMinor === '0' && <CopyBudgets spaceId={spaceId} month={month} m={t} />}
            {budget.lines.length > 0 && (
              <ul className="budget-lines">
                {budget.lines.map((l) => (
                  <BudgetRow
                    key={l.categoryAccountId}
                    spaceId={spaceId}
                    month={month}
                    line={l}
                    name={nameOf(l.categoryAccountId)}
                    currency={space.functionalCurrency}
                    locale={locale}
                    canEdit={permissions.canPost}
                    m={t.line}
                  />
                ))}
              </ul>
            )}
            {permissions.canPost && addable.length > 0 && (
              <>
                <h3 className="subhead">{t.addTitle}</h3>
                <AddBudget
                  spaceId={spaceId}
                  month={month}
                  categories={addable}
                  currency={space.functionalCurrency}
                  locale={locale}
                  m={t}
                  names={m.accountNames}
                />
              </>
            )}
          </section>
        </div>

        <section className="card" aria-labelledby="unbudgeted-title">
          <h2 id="unbudgeted-title">{t.unbudgetedTitle}</h2>
          <p className="hint-text">{t.unbudgetedLead}</p>
          {budget.unbudgeted.length === 0 ? (
            <p className="hint-text">—</p>
          ) : (
            <ul className="entries">
              {budget.unbudgeted.map((u) => (
                <li key={u.categoryAccountId} className="entry-row unbudgeted-row">
                  <span className="entry-main">
                    <span className="person-name">{nameOf(u.categoryAccountId)}</span>
                    {permissions.canPost && (
                      <AddBudget
                        spaceId={spaceId}
                        month={month}
                        categories={[]}
                        preset={{ categoryAccountId: u.categoryAccountId, label: nameOf(u.categoryAccountId) }}
                        currency={space.functionalCurrency}
                        locale={locale}
                        m={t}
                        names={m.accountNames}
                      />
                    )}
                  </span>
                  <span className="num entry-amount">{money(u.actualMinor)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
