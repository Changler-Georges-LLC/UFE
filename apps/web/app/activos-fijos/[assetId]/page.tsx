import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { DisposalForm, ImpairmentForm, PolicyChangeForm } from '@/components/FixedAssetForms';
import { type AssetDetail, monthLabel } from '@/lib/fixed-assets';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * US-118 / AC-27.1: one asset — its depreciation schedule, every month naming the policy version it
 * follows and summing to what is posted — its policy history, impairments and disposal.
 */
export default async function FixedAssetPage({ params }: { params: Promise<{ assetId: string }> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const { assetId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(assetId)) notFound();
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.fixedAssets;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [assetRes, accountsRes] = await Promise.all([
    apiGet<{ asset: AssetDetail }>(`/v1/spaces/${spaceId}/fixed-assets/${assetId}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  if (!assetRes.ok) notFound();
  const asset = assetRes.data.asset;
  const accounts = accountsRes.ok ? accountsRes.data.accounts : [];
  const fundedBy = accounts.find((a) => a.id === asset.fundingAccountId);
  const moneyAccounts = accounts.filter((a) => a.moneyKind && a.moneyKind !== 'credit_card' && !a.isGroup && !a.archived);
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const { totals } = asset.schedule;
  const gain = asset.disposal ? BigInt(asset.disposal.gainLossMinor) : 0n;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/activos-fijos" className="back-link">
          {t.detail.back}
        </Link>
        <h1>{asset.name}</h1>
        <p className="hint-text">
          {format(t.acquired, { date: day(asset.acquiredOn) })} · {format(t.detail.cost, { amount: money(asset.costMinor) })}
          {fundedBy ? ` · ${format(t.detail.funding, { account: accountName(fundedBy, m.accountNames) })}` : ''}
        </p>
        {asset.location && <p className="hint-text">{format(t.detail.location, { location: asset.location })}</p>}
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          {/* FR-273, AC-27.3: the disposal, its date, and the gain or loss said as one. */}
          {asset.disposal && (
            <section className="card wide-card">
              <p>{format(t.dispose.done, { date: day(asset.disposal.disposedOn), proceeds: money(asset.disposal.proceedsMinor) })}</p>
              <p className={gain < 0n ? 'budget-over' : ''}>
                {gain > 0n ? format(t.dispose.gain, { amount: money(gain.toString()) }) : gain < 0n ? format(t.dispose.loss, { amount: money((-gain).toString()) }) : t.dispose.even}
              </p>
            </section>
          )}
          {!asset.disposal && (
            <section className="card wide-card">
              <p className="big-figure num">{money(asset.netBookValueMinor)}</p>
              <p className="hint-text">{format(t.nbv, { amount: money(asset.netBookValueMinor) })}</p>
            </section>
          )}
          {/* FR-271, AC-27.1: the schedule names its policy version, and what is posted sums to accumulated depreciation. */}
          <section className="card wide-card" aria-labelledby="schedule-title">
            <h2 id="schedule-title">{t.detail.scheduleTitle}</h2>
            <p className="hint-text">{format(t.detail.scheduleNames, { version: String(asset.schedule.policyVersion), posted: money(asset.accumulatedDepreciationMinor) })}</p>
            <p className="hint-text">{format(t.detail.totals, { posted: money(totals.postedMinor), planned: money(totals.plannedMinor), total: money(totals.scheduledMinor) })}</p>
            <ul className="entries">
              {asset.schedule.rows.map((r) => (
                <li key={r.period} className="entry-row">
                  <span className="entry-main">
                    <span className="person-name">
                      {r.entryId ? <Link href={`/libro/asientos/${r.entryId}`}>{monthLabel(r.period, locale)}</Link> : monthLabel(r.period, locale)}{' '}
                      <span className="tag">{r.posted ? t.detail.posted : t.detail.planned}</span>
                    </span>
                    <span className="hint-text">
                      {format(t.detail.rowLine, { version: String(r.policyVersion), accumulated: money(r.accumulatedMinor), nbv: money(r.netBookValueMinor) })}
                    </span>
                  </span>
                  <span className="num entry-amount">{money(r.amountMinor)}</span>
                </li>
              ))}
            </ul>
          </section>
          <section className="card wide-card" aria-labelledby="policies-title">
            <h2 id="policies-title">{t.detail.policiesTitle}</h2>
            <ul className="entries">
              {asset.policies.map((p) => (
                <li key={p.version} className="entry-row">
                  <span className="entry-main">
                    <span className="person-name">{format(t.detail.policyFrom, { version: String(p.version), month: monthLabel(p.effectiveFrom, locale) })}</span>
                    <span className="hint-text">{format(t.policyLine, { version: String(p.version), method: t.methods[p.method], life: String(p.usefulLifeMonths), residual: money(p.residualMinor) })}</span>
                    {p.reason && <span className="hint-text">{format(t.detail.reason, { reason: p.reason })}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          {/* FR-274: each impairment shown as the owner's judgement, with the basis they gave. */}
          {asset.impairments.length > 0 && (
            <section className="card wide-card" aria-labelledby="impairments-title">
              <h2 id="impairments-title">{t.impair.title2}</h2>
              <ul className="entries">
                {asset.impairments.map((i) => (
                  <li key={i.id} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">
                        {format(t.impair.line, { date: day(i.impairedOn), amount: money(i.amountMinor) })} <span className="tag">{t.impair.label}</span>
                      </span>
                      <span className="hint-text">“{i.basis}”</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        {permissions.canPost && !asset.disposal && (
          <div className="stack-lg">
            <PolicyChangeForm spaceId={spaceId} asset={asset} currency={space.functionalCurrency} locale={locale} m={t} />
            <ImpairmentForm spaceId={spaceId} asset={asset} currency={space.functionalCurrency} locale={locale} today={today} m={t} />
            <DisposalForm spaceId={spaceId} asset={asset} money={moneyAccounts} currency={space.functionalCurrency} locale={locale} today={today} m={t} names={m.accountNames} />
          </div>
        )}
      </div>
    </div>
  );
}
