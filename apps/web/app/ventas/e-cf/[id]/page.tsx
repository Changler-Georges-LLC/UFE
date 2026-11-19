import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { CheckEcfStatus, ContinueEcf, CorrectEcf } from '@/components/IssueEcf';
import type { EcfDocumentView, EcfList } from '@/lib/ecf';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * E19 / US-094: one invoice's state, in words the business can repeat to its customer, with every move
 * and who made it (FR-198). A rejection code UFE cannot explain is shown as it came and flagged (FR-203).
 */
export default async function EcfDocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const t = MESSAGES[locale].ecf;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  if (space.kind !== 'business') redirect('/inicio');
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [res, listRes] = await Promise.all([apiGet<{ document: EcfDocumentView }>(`/v1/spaces/${spaceId}/ecf-documents/${id}`), apiGet<EcfList>(`/v1/spaces/${spaceId}/ecf-documents`)]);
  if (!res.ok) notFound();
  const d = res.data.document;
  // The documents it corrects or is corrected by, by their e-NCF.
  const others = listRes.ok ? listRes.data.documents : [];
  const corrected = d.correctsId ? others.find((o) => o.id === d.correctsId) : undefined;
  const notes = others.filter((o) => d.corrections.includes(o.id));
  const correctable = d.state === 'accepted' && d.correctsId === null && notes.every((n) => n.state === 'rejected');
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const when = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short', timeZone: space.timezone }).format(new Date(iso));
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const waiting = d.state === 'submitted' || d.state === 'contingent';

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/ventas/e-cf" className="back-link">
          {t.detailBack}
        </Link>
        <h1>{format(t.docTitle, { encf: d.encf, amount: money(d.totalMinor) })}</h1>
        <p>
          <span className={`tag ${d.state === 'accepted' ? 'tag-green' : d.state === 'draft' || d.state === 'signed' ? 'tag-blue' : 'tag-orange'}`}>{t.states[d.state]}</span>{' '}
          {d.escalated && <span className="tag tag-orange">{t.escalated}</span>} {d.contingency && <span className="tag tag-orange">{t.contingencyTag}</span>}{' '}
          {d.correctsId && <span className="tag tag-blue">{t.creditNoteTag}</span>}
        </p>
        {corrected && (
          <p>
            <Link href={`/ventas/e-cf/${corrected.id}`}>{format(t.corrects, { encf: corrected.encf })}</Link>
          </p>
        )}
        {d.reason && <p className="hint-text">{format(t.reasonLine, { reason: d.reason })}</p>}
        {notes.length > 0 && (
          <p className="hint-text">
            {t.correctedBy.split('{list}')[0]}
            {notes.map((n, i) => (
              <span key={n.id}>
                {i > 0 && ', '}
                <Link href={`/ventas/e-cf/${n.id}`}>{`${n.encf} (${t.states[n.state]})`}</Link>
              </span>
            ))}
          </p>
        )}
      </div>
      {d.simulated && (
        <p className="notice notice-info" role="note">
          {t.simulated}
        </p>
      )}
      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card stack" aria-labelledby="ecf-tell">
            <h2 id="ecf-tell" className="subhead">
              {t.tellTitle}
            </h2>
            <p>{t.tell[d.state]}</p>
            {d.simulated && <p className="hint-text">{t.tellSimulated}</p>}
            {d.contingency && (
              <p className="notice notice-info">
                {t.contingencyNote} <Link href="/reglas">{t.contingencyRule}</Link>
              </p>
            )}
            {waiting && permissions.canPost && <CheckEcfStatus spaceId={spaceId} documentId={d.id} label={d.state === 'contingent' ? t.resend : t.check} m={t} />}
            {(d.state === 'draft' || d.state === 'signed') && (
              <>
                <p className="hint-text">{t.draftNote}</p>
                {permissions.canPost && <ContinueEcf spaceId={spaceId} documentId={d.id} m={t} />}
              </>
            )}
          </section>
          {d.reconciliation && (
            <section className="card wide-card stack" aria-labelledby="ecf-recon">
              <h2 id="ecf-recon" className="subhead">
                {t.reconTitle}
              </h2>
              <p className={d.reconciliation.matched ? undefined : 'notice notice-error'}>
                {format(d.reconciliation.matched ? t.reconMatched : t.reconVariance, {
                  document: money(d.reconciliation.documentMinor),
                  posted: money(d.reconciliation.postedMinor),
                  variance: money(d.reconciliation.varianceMinor),
                })}
              </p>
            </section>
          )}
          {correctable && permissions.canPost && (
            <section className="card wide-card stack" aria-labelledby="ecf-correct">
              <h2 id="ecf-correct" className="subhead">
                {t.correctTitle}
              </h2>
              <p className="hint-text">{t.correctLead}</p>
              <CorrectEcf spaceId={spaceId} documentId={d.id} m={t} />
            </section>
          )}
          {d.rejection && (
            <section className="card wide-card stack" aria-labelledby="ecf-rejection">
              <h2 id="ecf-rejection" className="subhead">
                {t.rejectionTitle}
              </h2>
              {d.rejection.message && <p>{format(t.rejectionVerbatim, { message: d.rejection.message })}</p>}
              {!d.rejection.known && <p className="notice notice-info">{format(t.rejectionUnknown, { code: d.rejection.code })}</p>}
              <p className="hint-text">{t.rejectedNote}</p>
            </section>
          )}
          <section className="card wide-card stack" aria-labelledby="ecf-moves">
            <h2 id="ecf-moves" className="subhead">
              {t.states[d.state]}
            </h2>
            <ol className="tax-steps">
              {d.transitions.map((x) => (
                <li key={x.seq} className="stack">
                  <span>
                    {format(t.move, { state: t.states[x.to], when: when(x.at) })} <span className="hint-text">{x.actor === 'user' ? t.byUser : t.byPartner}</span>
                  </span>
                  {x.attempt !== null && <span className="hint-text">{format(t.attempt, { n: String(x.attempt) })}</span>}
                  {x.partnerReference && <span className="hint-text">{format(t.reference, { ref: x.partnerReference })}</span>}
                  {x.code && <span>{format(t.code, { code: x.code, message: x.message ?? '' })}</span>}
                </li>
              ))}
            </ol>
          </section>
        </div>
        <div className="stack-lg side-stack">
          <section className="card stack" aria-labelledby="ecf-details">
            <h2 id="ecf-details" className="subhead">
              {t.details}
            </h2>
            <p className="hint-text">{format(t.type, { type: d.ecfType })}</p>
            <p className="hint-text">{day(d.issuedOn)}</p>
            <p className="hint-text">{d.buyerTaxId ? format(t.buyer, { taxId: d.buyerTaxId }) : t.noBuyer}</p>
            <p className="hint-text">{format(t.itbis, { amount: money(d.itbisMinor) })}</p>
            {d.generation > 1 && <p className="hint-text">{format(t.generation, { n: String(d.generation) })}</p>}
          </section>
        </div>
      </div>
    </div>
  );
}
