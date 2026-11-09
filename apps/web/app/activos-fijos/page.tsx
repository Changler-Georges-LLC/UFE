import Link from 'next/link';
import { redirect } from 'next/navigation';
import { NewAssetForm, RunDepreciation } from '@/components/FixedAssetForms';
import { type AssetSummary, lastEndedMonth, monthLabel } from '@/lib/fixed-assets';
import { format, MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** Accounts that never pay for an asset: the register's own, and receivables, payables and stock. */
const NOT_FUNDING = new Set(['receivables', 'payables', 'inventory', 'fixed_assets', 'accumulated_depreciation', 'owner_drawings']);

/** E27 / US-118 / FR-270, FR-271: the asset register — cost, depreciation to date and book value — and the month's depreciation. */
export default async function FixedAssetsPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.fixedAssets;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [assetsRes, accountsRes] = await Promise.all([
    apiGet<{ assets: AssetSummary[] }>(`/v1/spaces/${spaceId}/fixed-assets`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  if (!assetsRes.ok || !accountsRes.ok) redirect('/inicio');
  const assets = assetsRes.data.assets;
  const held = assets.filter((a) => !a.disposal);
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const sum = (pick: (a: AssetSummary) => string) => held.reduce((s, a) => s + BigInt(pick(a)), 0n).toString();
  const funding = accountsRes.data.accounts.filter((a) => !a.isGroup && !a.archived && ['asset', 'liability', 'equity'].includes(a.type) && !NOT_FUNDING.has(a.templateKey ?? ''));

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
          <section className="card wide-card" aria-labelledby="register-title">
            <h2 id="register-title">{t.listTitle}</h2>
            {assets.length === 0 ? (
              <p className="hint-text">{t.empty}</p>
            ) : (
              <>
                <p className="hint-text">{format(t.totals, { cost: money(sum((a) => a.costMinor)), accumulated: money(sum((a) => a.accumulatedDepreciationMinor)), nbv: money(sum((a) => a.netBookValueMinor)) })}</p>
                <ul className="entries">
                  {assets.map((a) => (
                    <li key={a.id} className="entry-row">
                      <span className="entry-main">
                        <span className="person-name">
                          {a.name}
                          {a.disposal && <span className="tag">{t.disposedTag}</span>}
                        </span>
                        <span className="hint-text">
                          {format(t.acquired, { date: day(a.acquiredOn) })}
                          {a.location ? ` · ${a.location}` : ''}
                        </span>
                        <span className="hint-text">
                          {format(t.policyLine, { version: String(a.policy.version), method: t.methods[a.policy.method], life: String(a.policy.usefulLifeMonths), residual: money(a.policy.residualMinor) })}
                        </span>
                        {!a.disposal && <span className="hint-text">{a.nextPeriod ? format(t.next, { month: monthLabel(a.nextPeriod, locale) }) : t.upToDate}</span>}
                        <Link href={`/activos-fijos/${a.id}`} className="btn btn-ghost btn-small">
                          {t.open}
                        </Link>
                      </span>
                      <span className="num entry-amount">{a.disposal ? '—' : money(a.netBookValueMinor)}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </div>
        {permissions.canPost && (
          <div className="stack-lg">
            {held.length > 0 && <RunDepreciation spaceId={spaceId} latest={lastEndedMonth(today)} currency={space.functionalCurrency} locale={locale} m={t} />}
            <NewAssetForm spaceId={spaceId} funding={funding} currency={space.functionalCurrency} locale={locale} today={today} m={t} names={m.accountNames} />
          </div>
        )}
      </div>
    </div>
  );
}
