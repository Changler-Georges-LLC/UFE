import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AssetCard, AssetForm } from '@/components/AssetControls';
import type { AssetRegister } from '@/lib/assets';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-031: what is owned outside money accounts, each worth backed by a dated valuation — or none. */
export default async function AssetsPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.assets;

  const [detail, registerRes] = await Promise.all([apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`), apiGet<AssetRegister>(`/v1/spaces/${spaceId}/assets`)]);
  if (!detail.ok || !registerRes.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const { assets, counts } = registerRes.data;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
        {counts.total > 0 && (
          <p className="asset-counts">
            {format(counts.total === 1 ? t.countsOne : t.counts, { total: String(counts.total), valued: String(counts.valued), estimated: String(counts.estimated), unvalued: String(counts.unvalued) })}
          </p>
        )}
      </div>

      <div className="dash-grid">
        <div className="stack-lg">
          {assets.length === 0 && (
            <section className="card wide-card">
              <p className="hint-text">{t.empty}</p>
            </section>
          )}
          {assets.map((a) => (
            <AssetCard key={a.id} spaceId={spaceId} asset={a} currency={space.functionalCurrency} today={today} locale={locale} canEdit={permissions.canPost} m={t} edit={m.edit} tr={m.treatments} />
          ))}
        </div>

        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <AssetForm spaceId={spaceId} currency={space.functionalCurrency} today={today} locale={locale} m={t} />
          </div>
        )}
      </div>
    </div>
  );
}
