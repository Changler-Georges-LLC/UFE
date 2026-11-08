import Link from 'next/link';
import { redirect } from 'next/navigation';
import { EvidencePackage } from '@/components/EvidencePackage';
import { MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/** US-063 / FR-127: an evidence package for the accountant — a period's entries, documents and manifest. */
export default async function EvidencePage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const t = MESSAGES[locale].evidence;
  const detail = await apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: detail.data.space.timezone }).format(new Date());
  // The last complete month, the usual thing to send.
  const [y, m] = today.split('-').map(Number) as [number, number];
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  const [py, pm] = prev.split('-').map(Number) as [number, number];
  const from = `${prev}-01`;
  const to = new Date(Date.UTC(py, pm, 0)).toISOString().slice(0, 10);

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <EvidencePackage spaceId={spaceId} from={from} to={to} today={today} locale={locale} m={t} />
    </div>
  );
}
