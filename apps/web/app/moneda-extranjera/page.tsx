import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ForeignMovementForm, FxPolicyForm, RevaluationForm } from '@/components/FxForms';
import { SYSTEM_CATEGORY_KEYS } from '@/lib/accruals';
import { lastEndedMonth, monthLabel } from '@/lib/fixed-assets';
import { carriedRate, type FxView } from '@/lib/fx';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** Accounts moved only by their own flows — never the other side of a hand-made currency movement. */
const CONTROLLED = new Set(['receivables', 'payables', 'inventory', 'fixed_assets', 'accumulated_depreciation', 'prepaid_expenses', 'accrued_liabilities', 'deferred_income']);

/**
 * E27 / US-120 / FR-024, FR-277, FR-278: balances held in other currencies, each movement with its rate and
 * source, the revaluation policy, and each month's revaluation — a new entry, history untouched.
 */
export default async function ForeignCurrencyPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.fx;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [fxRes, accountsRes] = await Promise.all([apiGet<FxView>(`/v1/spaces/${spaceId}/fx`), apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`)]);
  if (!fxRes.ok || !accountsRes.ok) redirect('/inicio');
  const fx = fxRes.data;
  const all = accountsRes.data.accounts.filter((a) => !a.isGroup && !a.archived);
  const byId = new Map(accountsRes.data.accounts.map((a) => [a.id, a]));
  const foreign = all.filter((a) => a.currency && a.currency !== space.functionalCurrency);
  const counters = all.filter(
    (a) => a.currency === space.functionalCurrency && !CONTROLLED.has(a.templateKey ?? '') && !SYSTEM_CATEGORY_KEYS.has(a.templateKey ?? '') && (a.moneyKind || a.type === 'income' || a.type === 'expense'),
  );
  // The difference goes to the exchange-difference account, or another income or expense the owner keeps — never one UFE posts to on its own.
  const postings = all.filter((a) => (a.type === 'income' || a.type === 'expense') && (a.templateKey === 'fx_differences' || !SYSTEM_CATEGORY_KEYS.has(a.templateKey ?? '')));
  const pesos = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const name = (id: string) => (byId.get(id) ? accountName(byId.get(id)!, m.accountNames) : '—');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const policyLine = fx.policy
    ? format(t.policy.current, { version: String(fx.policy.version), count: String(fx.policy.accountIds.length), source: fx.policy.rateSource, account: name(fx.policy.postingAccountId) })
    : t.policy.none;
  const policyCurrencies = [...new Set((fx.policy?.accountIds ?? []).map((id) => byId.get(id)?.currency).filter((c): c is string => Boolean(c)))].sort();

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
          <section className="card wide-card" aria-labelledby="balances-title">
            <h2 id="balances-title">{t.balancesTitle}</h2>
            {fx.balances.length === 0 ? (
              <p className="hint-text">{t.noAccounts}</p>
            ) : (
              <ul className="entries">
                {fx.balances.map((b) => (
                  <li key={b.accountId} className="entry-row">
                    <span className="entry-main">
                      <Link href={`/libro/cuentas/${b.accountId}`} className="person-name">
                        {name(b.accountId)}
                      </Link>
                      <span className="hint-text">{format(t.balanceLine, { book: pesos(b.bookMinor), rate: carriedRate(b.bookMinor, b.foreignMinor) ?? '—' })}</span>
                    </span>
                    <span className="num entry-amount">{formatMinor(b.foreignMinor, b.currency, locale)}</span>
                  </li>
                ))}
              </ul>
            )}
            {permissions.canPost && (
              <Link href="/libro/cuentas/nueva" className="btn btn-ghost btn-small">
                {t.addAccount}
              </Link>
            )}
          </section>
          {/* The policy in force, said once: beside its form for who can change it, here for who reads. */}
          {!(permissions.canPost && foreign.length > 0) && (
            <section className="card wide-card" aria-labelledby="policy-title">
              <h2 id="policy-title">{t.policy.title}</h2>
              <p className="hint-text">{policyLine}</p>
            </section>
          )}
          {/* FR-278, AC-27.4: each revaluation — its rate, source and policy version, every balance before and after. */}
          {fx.revaluations.length > 0 && (
            <section className="card wide-card" aria-labelledby="revaluations-title">
              <h2 id="revaluations-title">{t.historyTitle}</h2>
              <ul className="entries">
                {fx.revaluations.map((r) => {
                  const net = BigInt(r.netMinor);
                  return (
                    <li key={r.id} className="entry-row">
                      <span className="entry-main">
                        <span className="person-name">{format(t.historyRow, { month: monthLabel(r.month, locale), currency: r.currency, rate: r.rate, version: String(r.policyVersion) })}</span>
                        <span className="hint-text">{format(t.historySource, { source: r.rateSource })}</span>
                        {r.lines.map((l) => (
                          <span key={l.accountId} className="hint-text">
                            {format(t.line, { account: name(l.accountId), foreign: formatMinor(l.foreignMinor, r.currency, locale), before: pesos(l.bookBeforeMinor), after: pesos(l.bookAfterMinor) })}
                          </span>
                        ))}
                        <span className={net < 0n ? 'hint-text budget-over' : 'hint-text'}>
                          {net > 0n ? format(t.gain, { amount: pesos(r.netMinor) }) : net < 0n ? format(t.loss, { amount: pesos((-net).toString()) }) : t.even}
                        </span>
                        {r.entryId && <Link href={`/libro/asientos/${r.entryId}`}>{t.entryLink}</Link>}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
        {permissions.canPost && foreign.length > 0 && (
          <div className="stack-lg">
            {fx.policy && policyCurrencies.length > 0 && <RevaluationForm spaceId={spaceId} currencies={policyCurrencies} latest={lastEndedMonth(today)} m={t} />}
            <FxPolicyForm spaceId={spaceId} policy={fx.policy} current={policyLine} foreign={foreign} postings={postings} m={t} names={m.accountNames} />
            <ForeignMovementForm spaceId={spaceId} foreign={foreign} counters={counters} functional={space.functionalCurrency} locale={locale} today={today} m={t} names={m.accountNames} />
          </div>
        )}
      </div>
    </div>
  );
}
