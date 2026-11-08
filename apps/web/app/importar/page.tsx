import Link from 'next/link';
import { redirect } from 'next/navigation';
import { FileImporter, ResumeImport } from '@/components/FileImporter';
import { MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import type { BatchView } from '@/lib/notebook';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/** US-061 / FR-121, FR-122, FR-128, FR-129: a spreadsheet or bank file, mapped, previewed, written in chunks. */
export default async function ImportPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.fileImport;
  const detail = await apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  const [accountsRes, batchesRes] = await Promise.all([
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ batches: BatchView[] }>(`/v1/spaces/${spaceId}/imports`),
  ]);
  if (!accountsRes.ok) redirect('/inicio');
  const money = accountsRes.data.accounts.filter((a) => a.moneyKind && !a.isGroup && !a.archived);
  const running = (batchesRes.ok ? batchesRes.data.batches : []).filter((b) => b.status === 'running');

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <div className="stack-lg">
        {running.length > 0 && (
          <section className="card wide-card" aria-labelledby="running-title">
            <h2 id="running-title">{t.runningTitle}</h2>
            <ul className="entries">
              {running.map((b) => (
                <ResumeImport key={b.id} spaceId={spaceId} batch={b} m={t} />
              ))}
            </ul>
          </section>
        )}
        <FileImporter spaceId={spaceId} money={money} currency={space.functionalCurrency} locale={locale} m={t} names={m.accountNames} />
      </div>
    </div>
  );
}
