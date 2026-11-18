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
  const { documents, issuable, simulated } = res.data;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const when = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short', timeZone: space.timezone }).format(new Date(iso));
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
      {simulated && (
        <p className="notice notice-info" role="note">
          {t.simulated}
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
                {s.blocker ? <p className="notice notice-info">{t.blockers[s.blocker]}</p> : permissions.canPost && <IssueEcf spaceId={spaceId} saleId={s.saleId} m={t} />}
              </li>
            ))}
          </ul>
        </section>
        <section className="card wide-card stack" aria-labelledby="ecf-documents">
          <h2 id="ecf-documents" className="subhead">
            {t.documentsTitle}
          </h2>
          {documents.length === 0 && <p className="hint-text">{t.documentsNone}</p>}
          {documents.map((d) => (
            <article key={d.id} className="stack" aria-labelledby={`ecf-${d.id}`}>
              <div className="card-head">
                <h3 id={`ecf-${d.id}`} className="subhead">
                  {format(t.docTitle, { encf: d.encf, amount: money(d.totalMinor) })}
                </h3>
                <span className={`tag ${stateTag(d.state)}`}>{t.states[d.state]}</span>
              </div>
              <p className="hint-text">
                {[format(t.type, { type: d.ecfType }), day(d.issuedOn), d.buyerTaxId ? format(t.buyer, { taxId: d.buyerTaxId }) : t.noBuyer, format(t.itbis, { amount: money(d.itbisMinor) }), d.generation > 1 ? format(t.generation, { n: String(d.generation) }) : null]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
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
              {d.state === 'rejected' && <p className="notice notice-info">{t.rejectedNote}</p>}
            </article>
          ))}
        </section>
      </div>
    </div>
  );
}
