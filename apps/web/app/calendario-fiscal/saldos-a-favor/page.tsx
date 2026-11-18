import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ClaimActions, OpenClaim } from '@/components/TaxClaimForms';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import type { TaxClaimView } from '@/lib/tax-profile';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * E18 / US-092: balance-in-favour claims, by the state the taxpayer reports (FR-193). Every event is
 * theirs; UFE never says the DGII received or decided anything (FR-194). Claims have no ledger effect
 * and are never assets (FR-195). A rejection shows the reason they were given and no opinion (FR-196).
 */
export default async function TaxClaimsPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const t = MESSAGES[locale].taxClaims;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  if (space.kind !== 'business') redirect('/calendario-fiscal');
  const res = await apiGet<{ claims: TaxClaimView[] }>(`/v1/spaces/${spaceId}/tax-claims`);
  if (!res.ok) redirect('/inicio');
  const claims = res.data.claims;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const [y, m] = today.split('-').map(Number) as [number, number];
  const lastMonth = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const monthName = (p: string) => new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${p}-01T00:00:00Z`));
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/calendario-fiscal" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          {claims.length === 0 && <p className="hint-text">{t.none}</p>}
          {claims.map((c) => (
            <section key={c.id} className="card wide-card stack" aria-labelledby={`claim-${c.id}`}>
              <div className="card-head">
                <h2 id={`claim-${c.id}`} className="subhead">
                  {format(t.claimTitle, { period: monthName(c.period), amount: money(c.amountMinor) })}
                </h2>
                <span className={`tag ${c.state === 'resolved' ? 'tag-green' : 'tag-orange'}`}>{t.states[c.state]}</span>
              </div>
              <p className="hint-text">{format(t.current, { state: t.states[c.state] })}</p>
              <ol className="tax-steps">
                {c.events.map((e) => (
                  <li key={e.id} className="stack">
                    <span>
                      {e.kind === 'document' && e.document ? (
                        <a href={`/v1/spaces/${spaceId}/tax-claims/${c.id}/events/${e.id}/file`} target="_blank" rel="noreferrer">
                          {format(t.eventDocument, { date: day(e.reportedOn), file: e.document.filename })}
                        </a>
                      ) : (
                        format(t.event, { date: day(e.reportedOn), state: t.states[e.state] })
                      )}{' '}
                      <span className="hint-text">{t.reportedByYou}</span>
                    </span>
                    {e.note && <span className="hint-text">{e.note}</span>}
                    {e.reason && <span>{format(t.reason, { reason: e.reason })}</span>}
                    {e.disputeRoute && <span className="hint-text">{format(t.route, { route: e.disputeRoute })}</span>}
                  </li>
                ))}
              </ol>
              {c.state === 'rejected' && <p className="notice notice-info">{t.rejectedNote}</p>}
              {permissions.canPost && <ClaimActions spaceId={spaceId} claimId={c.id} next={c.next} today={today} m={t} />}
            </section>
          ))}
        </div>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <OpenClaim spaceId={spaceId} today={today} defaultPeriod={lastMonth} locale={locale} m={t} />
          </div>
        )}
      </div>
    </div>
  );
}
