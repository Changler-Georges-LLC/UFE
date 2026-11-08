import Link from 'next/link';
import { redirect } from 'next/navigation';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { getCurrentSession, getSpaces } from '@/lib/session.server';
import { DownloadLink } from '@/components/DownloadLink';
import { RestoreArchive } from '@/components/RestoreArchive';

export const CSV_ENTITIES = ['accounts', 'entries', 'obligations', 'assets', 'documents'] as const;

/**
 * US-065 / FR-131, FR-133, FR-134: take everything — every space, one space, or a spreadsheet — free.
 * US-066 / FR-132: and bring an export back, checked figure by figure.
 */
export default async function ExportPage() {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.exportData;
  const spaces = await getSpaces();
  const active = spaces.find((s) => s.isActive) ?? spaces[0];
  const label = (s: (typeof spaces)[number]) => (s.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[s.kind]} · ${s.name ?? ''}`);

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
        <section className="card wide-card" aria-labelledby="all-title">
          <h2 id="all-title">{t.everythingTitle}</h2>
          <p className="hint-text">{t.everythingHelp}</p>
          <DownloadLink className="btn btn-primary btn-block" href="/exportar/descargar?espacio=todos" fallbackName="ufe-todo.zip">
            {t.everything}
          </DownloadLink>
          <p className="hint-text">{t.contents}</p>
        </section>
        <section className="card wide-card" aria-labelledby="spaces-title">
          <h2 id="spaces-title">{t.spacesTitle}</h2>
          <ul className="entries">
            {spaces.map((s) => (
              <li key={s.id} className="entry-row">
                <span className="person-name">{label(s)}</span>
                <DownloadLink className="btn btn-ghost btn-small" href={`/exportar/descargar?espacio=${s.id}`} fallbackName="ufe-espacio.zip">
                  {t.download}
                </DownloadLink>
              </li>
            ))}
          </ul>
        </section>
        {active && (
          <section className="card wide-card" aria-labelledby="csv-title">
            <h2 id="csv-title">{format(t.csvTitle, { space: label(active) })}</h2>
            <p className="hint-text">{t.csvHelp}</p>
            <ul className="entries">
              {CSV_ENTITIES.map((e) => (
                <li key={e} className="entry-row">
                  <span className="person-name">{t.entities[e]}</span>
                  <DownloadLink className="btn btn-ghost btn-small" href={`/exportar/descargar?espacio=${active.id}&csv=${e}`} fallbackName={`${e}.csv`}>
                    {t.download} CSV
                  </DownloadLink>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="card wide-card" aria-labelledby="restore-title">
          <h2 id="restore-title">{t.restore.title}</h2>
          <p className="hint-text">{t.restore.help}</p>
          <RestoreArchive m={t.restore} kinds={m.spaceKinds} />
        </section>
      </div>
    </div>
  );
}
