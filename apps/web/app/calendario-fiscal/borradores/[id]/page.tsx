import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession } from '@/lib/session.server';
import type { DeclarationDraftView, EvidenceItem } from '@/lib/tax-profile';

/**
 * E18 / US-091: a declaration draft. It says on its face that it is not a filing, not submitted and not
 * advice (FR-189); lists the rule versions every figure came from (FR-190) and the documents attached and
 * missing, by name (FR-191); and exports as a PDF and a structured file, both marked drafts (FR-192).
 * Nothing here submits anything.
 */
export default async function DeclarationDraftPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const all = MESSAGES[locale];
  const t = all.declarationDraft;
  const res = await apiGet<{ draft: DeclarationDraftView }>(`/v1/spaces/${spaceId}/declaration-drafts/${id}`);
  if (!res.ok) {
    if (res.status === 401) redirect('/entrar');
    notFound();
  }
  const d = res.data.draft;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const monthName = new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d.period}-01T00:00:00Z`));
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
  const money = (minor: string) => formatMinor(minor, 'DOP', locale);
  const e = d.estimate;
  const base = `/v1/spaces/${spaceId}/declaration-drafts/${d.id}`;
  const evidence = (list: EvidenceItem[]) =>
    list.length === 0 ? (
      <p className="hint-text">{t.none}</p>
    ) : (
      <ul className="entries">
        {list.map((x) => (
          <li key={x.id} className="entry-row">
            <span className="entry-main">
              <span>{format(t.billLine, { supplier: x.supplier, reference: x.reference ?? t.noRef, date: day(x.date), itbis: money(x.itbisMinor) })}</span>
              {x.files.length > 0 && <span className="hint-text">{format(t.files, { files: x.files.join(', ') })}</span>}
            </span>
          </li>
        ))}
      </ul>
    );

  return (
    <div className="dash">
      <div className="page-head">
        <Link href={`/calendario-fiscal/it1/${d.period}`} className="back-link">
          {t.back}
        </Link>
        <h1>{format(t.title, { period: monthName })}</h1>
      </div>
      {/* FR-189: on its face. */}
      <p className="notice notice-error" role="note">
        <strong>{t.statement}</strong>
      </p>
      <p className="hint-text">{format(t.made, { date: day(d.createdAt) })}</p>
      <div className="stack-lg">
        <section className="card wide-card stack" aria-labelledby="draft-figures">
          <h2 id="draft-figures">{t.figures}</h2>
          <dl className="payslip-sum">
            <div>
              <dt>{t.charged}</dt>
              <dd className="num">{money(e.result.chargedMinor)}</dd>
            </div>
            <div>
              <dt>{t.paid}</dt>
              <dd className="num">{money(e.result.paidMinor)}</dd>
            </div>
            <div>
              <dt>{t.difference}</dt>
              <dd className="num">{money(e.result.differenceMinor)}</dd>
            </div>
          </dl>
          <p className="hint-text">{format(t.confidence, { level: all.taxEstimate.confidence.levels[e.confidence.level] })}</p>
        </section>

        <section className="card wide-card stack" aria-labelledby="draft-rules">
          <h2 id="draft-rules">{t.rules}</h2>
          <ul className="stack">
            {d.ruleSets.map((r) => (
              <li key={r.id}>
                <Link href={`/reglas/${r.id}`}>{format(t.ruleLine, { title: r.title, version: String(r.version) })}</Link> <span className="tag tag-orange">{r.signed ? t.signed : t.unsigned}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="card wide-card stack" aria-labelledby="draft-evidence">
          <h2 id="draft-evidence">{t.evidence}</h2>
          <h3 className="subhead">{t.missing}</h3>
          {evidence(d.evidence.missing)}
          <h3 className="subhead">{t.attached}</h3>
          {evidence(d.evidence.attached)}
        </section>

        <section className="card wide-card stack" aria-labelledby="draft-exports">
          <h2 id="draft-exports">{t.exports}</h2>
          <p>
            <a href={`${base}/export.pdf?lang=${locale}`} download>
              {t.pdf}
            </a>
          </p>
          <p>
            <a href={`${base}/export.json`} download>
              {t.json}
            </a>
          </p>
          <p className="hint-text">{t.exportNote}</p>
        </section>
      </div>
    </div>
  );
}
