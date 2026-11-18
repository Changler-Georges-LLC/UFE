import Link from 'next/link';
import { redirect } from 'next/navigation';
import { format, type Messages, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
}

interface DgiiFormatView {
  format: '606' | '607';
  period: string;
  taxId: string;
  rows: { documentId: string; reference: string; date: string; line: string; suggested: string[] }[];
  excluded: { documentId: string; reference: string | null; date: string; reason: keyof Messages['dgiiFormats']['reasons'] }[];
  text: string;
}

/**
 * The DGII formats 606 and 607 for a month, built from the ledger with the layout of Norma General
 * 07-2018 (Anexos A and B): every line shown, everything left out named with its reason, and the TXT to
 * download. A draft to check with the DGII's tool — UFE sends nothing.
 */
export default async function DgiiFormatsPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const t = MESSAGES[locale].dgiiFormats;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  if (space.kind !== 'business') redirect('/calendario-fiscal');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const [y, m] = today.split('-').map(Number) as [number, number];
  const asked = (await searchParams).period;
  const period = asked && /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
  const tag = locale === 'es' ? 'es-DO' : locale;
  const monthName = new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${period}-01T00:00:00Z`));
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const [r606, r607] = await Promise.all([
    apiGet<{ file: DgiiFormatView }>(`/v1/spaces/${spaceId}/dgii-formats/606?period=${period}`),
    apiGet<{ file: DgiiFormatView }>(`/v1/spaces/${spaceId}/dgii-formats/607?period=${period}`),
  ]);

  const card = (title: string, res: typeof r606, note: string) => {
    if (!res.ok) {
      const code = res.error?.code as keyof typeof t.refused | undefined;
      return (
        <section className="card wide-card stack">
          <h2 className="subhead">{title}</h2>
          <p className="notice notice-error" role="alert">
            {(code && t.refused[code]) || t.refused.generic}
          </p>
          {code?.startsWith('tax_') && <Link href="/perfil-fiscal">{t.profileLink}</Link>}
        </section>
      );
    }
    const f = res.data.file;
    return (
      <section className="card wide-card stack" aria-label={title}>
        <div className="card-head">
          <h2 className="subhead">{title}</h2>
          <a className="btn btn-primary btn-small" href={`/v1/spaces/${spaceId}/dgii-formats/${f.format}/file?period=${period}`} download>
            {t.download}
          </a>
        </div>
        <p className="hint-text">{format(t.count, { n: String(f.rows.length) })}</p>
        <h3 className="subhead">{t.lines}</h3>
        {f.rows.length === 0 ? (
          <p className="hint-text">{t.none}</p>
        ) : (
          <ul className="entries">
            {f.rows.map((r) => (
              <li key={r.documentId} className="entry-row">
                <span className="entry-main">
                  <span>
                    {r.reference} · {day(r.date)}
                  </span>
                  <code className="hint-text dgii-line">{r.line}</code>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="hint-text">{note}</p>
        <h3 className="subhead">{t.excluded}</h3>
        {f.excluded.length === 0 ? (
          <p className="hint-text">{t.none}</p>
        ) : (
          <ul className="entries">
            {f.excluded.map((x) => (
              <li key={x.documentId} className="entry-row">
                <span className="entry-main">
                  <span>
                    {x.reference ?? '—'} · {day(x.date)}
                  </span>
                  <span className="hint-text">{t.reasons[x.reason]}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  };

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/calendario-fiscal" className="back-link">
          {t.back}
        </Link>
        <h1>{format(t.title, { period: monthName })}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <form className="settle-actions" method="get">
        <label htmlFor="dgii-period" className="visually-hidden">
          {t.month}
        </label>
        <input id="dgii-period" name="period" type="month" defaultValue={period} max={today.slice(0, 7)} />
        <button type="submit" className="btn btn-ghost btn-small">
          {t.show}
        </button>
      </form>
      <p className="notice notice-info" role="note">
        {t.notRecorded}
      </p>
      <div className="stack-lg">
        {card(t.f606, r606, t.suggested)}
        {card(t.f607, r607, t.incomeType)}
      </div>
    </div>
  );
}
