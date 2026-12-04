import Link from 'next/link';
import { redirect } from 'next/navigation';
import { IssueEcf } from '@/components/IssueEcf';
import type { EcfList } from '@/lib/ecf';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * E19 / US-093: electronic invoices, issued from the sales that recorded the revenue. Every move is shown
 * with who made it (FR-198). While the partner is a stand-in, the page says nothing reached the DGII.
 */
export default async function EcfPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const t = MESSAGES[locale].ecf;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  if (space.kind !== 'business') redirect('/inicio');
  const res = await apiGet<EcfList>(`/v1/spaces/${spaceId}/ecf-documents`);
  if (!res.ok) redirect('/ventas');
  const { documents, issuable, simulated, available, certificate } = res.data;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const stateTag = (s: string) => (s === 'accepted' ? 'tag-green' : s === 'draft' || s === 'signed' ? 'tag-blue' : 'tag-orange');

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/ventas" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      {!available ? (
        <p className="notice notice-info" role="note">
          {t.unavailable}
        </p>
      ) : (
        simulated && (
          <p className="notice notice-info" role="note">
            {t.simulated}
          </p>
        )
      )}
      {certificate && (certificate.expired || certificate.expiresSoon) && (
        <p className={`notice ${certificate.expired ? 'notice-error' : 'notice-info'}`} role={certificate.expired ? 'alert' : 'note'}>
          {format(certificate.expired ? t.certificateExpired : t.certificateSoon, { date: day(certificate.expiresOn) })}
        </p>
      )}
      <div className="dash-grid">
        <section className="card wide-card stack" aria-labelledby="ecf-issuable">
          <h2 id="ecf-issuable" className="subhead">
            {t.issuableTitle}
          </h2>
          {issuable.length === 0 && <p className="hint-text">{t.issuableNone}</p>}
          <ul className="stack">
            {issuable.map((s) => (
              <li key={s.saleId} className="stack">
                <span>{format(t.sale, { reference: s.reference, date: day(s.soldOn), amount: money(s.totalMinor) })}</span>
                {s.customerName && <span className="hint-text">{format(t.customer, { name: s.customerName })}</span>}
                {s.blocker ? <p className="notice notice-info">{t.blockers[s.blocker]}</p> : available && permissions.canPost && <IssueEcf spaceId={spaceId} saleId={s.saleId} m={t} />}
              </li>
            ))}
          </ul>
        </section>
        <section className="card wide-card stack" aria-labelledby="ecf-documents">
          <h2 id="ecf-documents" className="subhead">
            {t.documentsTitle}
          </h2>
          {documents.length === 0 && <p className="hint-text">{t.documentsNone}</p>}
          <ul className="stack">
            {documents.map((d) => (
              <li key={d.id} className="stack">
                <div className="card-head">
                  <Link href={`/ventas/e-cf/${d.id}`}>{format(t.docTitle, { encf: d.encf, amount: money(d.totalMinor) })}</Link>
                  <span>
                    <span className={`tag ${stateTag(d.state)}`}>{t.states[d.state]}</span> {d.escalated && <span className="tag tag-orange">{t.escalated}</span>} {d.contingency && <span className="tag tag-orange">{t.contingencyTag}</span>} {d.correctsId && <span className="tag tag-blue">{t.creditNoteTag}</span>}{' '}
                    {d.reconciliation && !d.reconciliation.matched && <span className="tag tag-orange">{t.reconTag}</span>}
                  </span>
                </div>
                <span className="hint-text">
                  {[format(t.type, { type: d.ecfType }), day(d.issuedOn), d.buyerTaxId ? format(t.buyer, { taxId: d.buyerTaxId }) : t.noBuyer, d.generation > 1 ? format(t.generation, { n: String(d.generation) }) : null]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
