import Link from 'next/link';
import { redirect } from 'next/navigation';
import { OfflinePanel } from '@/components/OfflinePanel';
import { QuickCapture } from '@/components/QuickCapture';
import type { AvailableMoney } from '@/lib/available';
import { rankCategories } from '@/lib/capture';
import { MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import { payFromAccounts, spendCategories, type SpendView } from '@/lib/spending';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * US-069 / FR-139: the phone's first screen — what is available to spend, and a spend recorded in
 * seconds. Counting cash and the full forms are one tap away; review is there, but not first.
 */
export default async function CapturePage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.capture;
  const [detail, accountsRes, recentRes, availableRes] = await Promise.all([
    apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ spending: SpendView[] }>(`/v1/spaces/${spaceId}/spending?limit=50`),
    apiGet<AvailableMoney>(`/v1/spaces/${spaceId}/available-money?horizon=now`),
  ]);
  if (!detail.ok || !accountsRes.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const accounts = accountsRes.data.accounts;
  const recent = recentRes.ok ? recentRes.data.spending : [];
  const categories = rankCategories(spendCategories(accounts), recent);
  const payers = payFromAccounts(accounts);
  const cash = payers.find((a) => a.moneyKind === 'cash');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());

  return (
    <div className="dash capture-page">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
      </div>
      <div className="stack-lg">
        {availableRes.ok && (
          <Link href="/disponible" className="card wide-card capture-available">
            <span className="hint-text">{t.available}</span>
            <span className="capture-figure">{formatMinor(availableRes.data.totalMinor, space.functionalCurrency, locale)}</span>
          </Link>
        )}
        {!permissions.canPost ? (
          <p className="notice notice-info">{t.cannotPost}</p>
        ) : categories.length === 0 || payers.length === 0 ? (
          <p className="notice notice-info">
            {t.setUp} <Link href="/inicio">{t.back}</Link>
          </p>
        ) : (
          <>
          <OfflinePanel spaceId={spaceId} categories={categories} payers={payers} m={t.offline} names={m.accountNames} />
          <QuickCapture
            spaceId={spaceId}
            currency={space.functionalCurrency}
            locale={locale}
            today={today}
            categories={categories}
            payers={payers}
            recent={recent.map((s) => ({ paymentAccountId: s.paymentAccountId }))}
            m={t}
            names={m.accountNames}
          />
          </>
        )}
        <nav className="expected-actions" aria-label={t.elsewhere}>
          {cash && (
            <Link href={`/libro/cuentas/${cash.id}#contar`} className="btn btn-ghost btn-small">
              {t.count}
            </Link>
          )}
          <Link href="/gastos" className="btn btn-ghost btn-small">
            {t.split}
          </Link>
          <Link href="/libro" className="btn btn-ghost btn-small">
            {t.review}
          </Link>
        </nav>
      </div>
    </div>
  );
}
