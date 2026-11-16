import Link from 'next/link';
import { redirect } from 'next/navigation';
import { FileImporter, ResumeImport } from '@/components/FileImporter';
import { format, MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import type { BatchView, Institution } from '@/lib/notebook';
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
  const [accountsRes, batchesRes, templatesRes] = await Promise.all([
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ batches: BatchView[] }>(`/v1/spaces/${spaceId}/imports`),
    apiGet<{ institutions: Institution[] }>(`/v1/spaces/${spaceId}/imports/templates`),
  ]);
  if (!accountsRes.ok) redirect('/inicio');
  const money = accountsRes.data.accounts.filter((a) => a.moneyKind && !a.isGroup && !a.archived);
  const batches = batchesRes.ok ? batchesRes.data.batches : [];
  const running = batches.filter((b) => b.status === 'running');
  const done = batches.filter((b) => b.status === 'completed').slice(0, 10);
  const institutions = templatesRes.ok ? templatesRes.data.institutions : [];
  const dateFmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: space.timezone });
  // AC-26.4: an import inspected later still says what read it and how sure that reading was.
  const readWith = (b: BatchView) => {
    if (b.template) {
      const name = institutions.find((i) => i.id === b.template!.institution)?.name ?? b.template.institution;
      return format(t.historyTemplate, { name, version: String(b.template.version) });
    }
    return b.source === 'notebook' ? t.historyNotebook : t.historySpreadsheet;
  };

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
        <FileImporter spaceId={spaceId} institutions={institutions} money={money} currency={space.functionalCurrency} locale={locale} m={t} names={m.accountNames} />
        {done.length > 0 && (
          <section className="card wide-card" aria-labelledby="history-title">
            <h2 id="history-title">{t.historyTitle}</h2>
            <ul className="entries">
              {done.map((b) => (
                <li key={b.id} className="entry-row">
                  <span className="entry-main">
                    <span className="person-name">{format(t.historyRow, { name: b.fileName ?? t.unnamed, date: dateFmt.format(new Date(b.createdAt)) })}</span>
                    <span className="hint-text">{format(t.historyRead, { template: readWith(b) })}</span>
                    <span className="hint-text">{format(t.confidenceLabel, { confidence: t.confidence[b.parseConfidence] })}</span>
                    <span className="hint-text">
                      {format(t.historyCounts, { written: String(b.writtenCount), already: String(b.alreadyRecordedCount), unreadable: String(b.unreadable.length) })}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
