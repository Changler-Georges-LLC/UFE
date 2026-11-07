import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CashCountForm } from '@/components/CashCountForm';
import { PettyCashFundForm, PettyCashSpendForm, PettyCashTopUp } from '@/components/PettyCash';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { FundView, PettyCashMovementView } from '@/lib/petty-cash';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

const SYSTEM_EXPENSES = new Set(['cash_over_short', 'cost_of_sales', 'sales_discounts', 'bad_debts', 'inventory_shrinkage']);

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-049 / FR-099: petty cash — the float, what was paid from it, its top-ups and its count. */
export default async function PettyCashPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.pettyCash;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [fundsRes, accountsRes] = await Promise.all([
    apiGet<{ funds: FundView[] }>(`/v1/spaces/${spaceId}/petty-cash`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  if (!fundsRes.ok || !accountsRes.ok) redirect('/inicio');
  const funds = fundsRes.data.funds;
  const details = await Promise.all(funds.map((f) => apiGet<{ fund: FundView; movements: PettyCashMovementView[] }>(`/v1/spaces/${spaceId}/petty-cash/${f.id}`)));
  const movements = new Map(details.map((d, i) => [funds[i]!.id, d.ok ? d.data.movements : []]));
  const accounts = accountsRes.data.accounts;
  const boxes = new Set(funds.map((f) => f.accountId));
  // The float and top-ups come from the register or the bank — never from another petty-cash box.
  const sources = accounts.filter((a) => (a.moneyKind === 'cash' || a.moneyKind === 'bank') && !a.isGroup && !a.archived && !boxes.has(a.id));
  // What the product posts on its own (cost of goods, discounts, bad debts, shrinkage, count differences) is not a petty-cash expense.
  const categories = accounts.filter((a) => a.type === 'expense' && !a.isGroup && !a.archived && !SYSTEM_EXPENSES.has(a.templateKey ?? ''));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());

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
          {funds.length === 0 && (
            <section className="card wide-card">
              <p className="hint-text">{t.empty}</p>
            </section>
          )}
          {funds.map((f) => {
            const c = f.lastCount;
            return (
              <section key={f.id} className="card wide-card" aria-labelledby={`fund-${f.id}`}>
                <div className="card-head">
                  <h2 id={`fund-${f.id}`}>{f.name}</h2>
                  {permissions.canPost && (
                    <span className="expected-actions">
                      <PettyCashTopUp spaceId={spaceId} fund={f} sources={sources} currency={space.functionalCurrency} locale={locale} m={t.topUp} names={m.accountNames} />
                    </span>
                  )}
                </div>
                <p className="big-figure num">{money(f.balanceMinor)}</p>
                <dl className="income-compare sales-split">
                  <div>
                    <dt>{t.float}</dt>
                    <dd className="num">{money(f.floatMinor)}</dd>
                  </div>
                  <div>
                    <dt>{t.spent}</dt>
                    <dd className="num">{money(f.spentSinceTopUpMinor)}</dd>
                  </div>
                  <div>
                    <dt>{t.toRestore}</dt>
                    <dd className="num">{money(f.toRestoreMinor)}</dd>
                  </div>
                </dl>
                {/* FR-099: the count reconciles the box; a difference is shown with its reason, never absorbed. */}
                <p className="hint-text">
                  {c ? format(t.lastCount, { date: day(c.date), counted: money(c.countedMinor), expected: money(c.expectedMinor) }) : t.noCount}
                </p>
                {c && (
                  <p className={`hint-text ${c.varianceMinor === '0' ? '' : 'budget-over'}`}>
                    {c.varianceMinor === '0' ? t.lastCountMatch : format(t.lastCountVariance, { amount: money(c.varianceMinor), reason: c.reason ? m.cashCount.reasons[c.reason] : '' })}
                  </p>
                )}
                <h3>{t.movementsTitle}</h3>
                <ul className="entries">
                  {(movements.get(f.id) ?? []).slice(0, 10).map((mv) => {
                    const counter = byId.get(mv.counterAccountId);
                    return (
                      <li key={mv.id} className="entry-row">
                        <span className="entry-main">
                          <span className="person-name">{mv.description ?? t.kinds[mv.kind]}</span>
                          <span className="hint-text">
                            {day(mv.movedOn)} · {t.kinds[mv.kind]}
                            {counter && ` · ${accountName(counter, m.accountNames)}`}
                          </span>
                        </span>
                        <span className="num entry-amount">{money(mv.amountMinor)}</span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            {funds.length > 0 && (
              <PettyCashSpendForm
                spaceId={spaceId}
                funds={funds}
                categories={categories}
                currency={space.functionalCurrency}
                today={today}
                locale={locale}
                m={t.spendForm}
                names={m.accountNames}
              />
            )}
            {funds.map((f) => (
              <section key={f.id} aria-label={`${t.countTitle}: ${f.name}`}>
                <CashCountForm spaceId={spaceId} accountId={f.accountId} currency={space.functionalCurrency} expectedMinor={f.balanceMinor} locale={locale} m={m.cashCount} />
              </section>
            ))}
            <PettyCashFundForm spaceId={spaceId} sources={sources} currency={space.functionalCurrency} today={today} locale={locale} m={t.fundForm} names={m.accountNames} />
          </div>
        )}
      </div>
    </div>
  );
}
