import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ConsentNoticeView } from '@/components/ConsentNoticeView';
import { ReconsentForm } from '@/components/ReconsentForm';
import type { ConsentNotice } from '@/lib/connections';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/** US-105 / FR-232, AC-22.2: a paused connection's changed notice — read, then agreed to, or disconnected. */
export default async function ReconsentPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) redirect('/conexiones');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.connections;
  const [detail, res] = await Promise.all([
    apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`),
    apiGet<{ notice: ConsentNotice }>(`/v1/spaces/${spaceId}/connections/${id}/notice`),
  ]);
  if (!detail.ok) redirect('/inicio');
  const space = detail.data.space;
  const spaceLabel = space.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[space.kind]} · ${space.name ?? ''}`;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/conexiones" className="back-link">
          {t.consent.back}
        </Link>
        <h1>{res.ok ? format(t.reconsent.title, { provider: res.data.notice.provider.name }) : t.title}</h1>
        {res.ok && <p className="hint-text">{t.reconsent.lead}</p>}
      </div>
      <section className="card wide-card consent-notice" aria-labelledby="reconsent-notice">
        <h2 id="reconsent-notice" className="visually-hidden">
          {t.reconsent.lead}
        </h2>
        {space.role !== 'owner' && space.role !== 'administrator' ? (
          <p className="hint-text">{t.onlyManagers}</p>
        ) : !res.ok ? (
          <p className="hint-text">{t.reconsent.unavailable}</p>
        ) : (
          <>
            <ConsentNoticeView notice={res.data.notice} spaceLabel={spaceLabel} locale={locale} t={t} roles={m.members.roles} />
            <ReconsentForm spaceId={spaceId} connectionId={id} noticeVersion={res.data.notice.version} t={t} />
          </>
        )}
      </section>
    </div>
  );
}
