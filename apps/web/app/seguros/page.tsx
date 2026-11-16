import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ClaimStatusForm } from '@/components/ClaimStatusForm';
import { FigureLabel } from '@/components/FigureLabel';
import { PolicyActions } from '@/components/PolicyActions';
import { PolicyForm } from '@/components/PolicyForm';
import { format, MESSAGES } from '@/lib/i18n';
import type { Policy } from '@/lib/insurance';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession } from '@/lib/session.server';

/**
 * E25 / US-114 / FR-258–FR-260: a space's policies — when each ends, so cover does not lapse unnoticed —
 * and its claims, each status attributed to the insurer or to the person, never blended. No payout is
 * estimated and no exclusion is interpreted.
 */
export default async function InsurancePage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.insurance;
  const res = await apiGet<{ policies: Policy[] }>(`/v1/spaces/${spaceId}/insurance`);
  const policies = res.ok ? res.data.policies : [];
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santo_Domingo' }).format(new Date());
  const stateTag = { active: 'tag tag-blue', renewing_soon: 'tag tag-orange', lapsed: 'tag tag-orange', ended: 'tag' } as const;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <div className="dash-grid">
        <section className="card wide-card" aria-labelledby="policies-title">
          <h2 id="policies-title" className="visually-hidden">
            {t.title}
          </h2>
          {policies.length === 0 ? (
            <p className="hint-text">{t.none}</p>
          ) : (
            <ul className="entries">
              {policies.map((p) => (
                <li key={p.id} id={`p-${p.id}`} className="entry-row">
                  <div className="entry-main">
                    <span className="person-name">
                      {p.insurer} · {t.kinds[p.kind]} <span className={stateTag[p.state]}>{t.states[p.state]}</span>
                    </span>
                    <span>{p.insured}</span>
                    {p.policyNumber && <span className="hint-text">{format(t.number, { number: p.policyNumber })}</span>}
                    {p.currentTerm && <span className="hint-text">{format(t.term, { start: day(p.currentTerm.startsOn), end: day(p.currentTerm.endsOn) })}</span>}
                    {p.state === 'ended' && p.endedOn ? (
                      <span className="hint-text">{format(t.endedOn, { date: day(p.endedOn) })}</span>
                    ) : (
                      p.daysToEnd !== null && (
                        <span className={p.state === 'active' ? 'hint-text' : 'notice notice-info'}>
                          {p.daysToEnd >= 0 ? format(t.daysLeft, { n: String(p.daysToEnd) }) : format(t.daysPast, { n: String(-p.daysToEnd) })}
                        </span>
                      )
                    )}
                    {p.sumInsuredMinor && <span className="hint-text">{format(t.sumInsured, { amount: formatMinor(p.sumInsuredMinor, p.currency, locale) })}</span>}
                    {p.premiumMinor && (
                      <span className="hint-text">
                        {p.premiumCadence
                          ? format(t.premium, { amount: formatMinor(p.premiumMinor, p.currency, locale), cadence: t.cadences[p.premiumCadence] })
                          : format(t.premiumOnly, { amount: formatMinor(p.premiumMinor, p.currency, locale) })}
                      </span>
                    )}
                    {p.coverage && (
                      <div className="stack policy-coverage">
                        <span className="hint-text">{t.coverage}</span>
                        <span>{p.coverage}</span>
                        {p.coverageSource === 'user_entered' && <FigureLabel label="user_recorded" m={m.figureLabels} />}
                      </div>
                    )}
                    <div className="stack">
                      <span className="person-name">{t.claims.title}</span>
                      {p.claims.length === 0 ? (
                        <span className="hint-text">{t.claims.none}</span>
                      ) : (
                        p.claims.map((c) => (
                          <div key={c.id} className="claim">
                            <span>{c.description}</span>
                            <span className="hint-text">
                              {format(t.claims.incident, { date: day(c.incidentOn) })}
                              {c.claimNumber ? ` · ${format(t.claims.number, { number: c.claimNumber })}` : ''}
                            </span>
                            <div className="compare-sides">
                              <div className="compare-side" data-source="insurer">
                                <span className="hint-text">{t.claims.byInsurer}</span>
                                {c.byInsurer.latest ? (
                                  <span>{format(t.claims.reported, { status: t.statuses[c.byInsurer.latest.status], date: day(c.byInsurer.latest.reportedOn) })}</span>
                                ) : (
                                  <span className="hint-text">{t.claims.noInsurer}</span>
                                )}
                              </div>
                              <div className="compare-side" data-source="user">
                                <span className="hint-text">{t.claims.byUser}</span>
                                {c.byUser.latest ? (
                                  <span>{format(t.claims.reported, { status: t.statuses[c.byUser.latest.status], date: day(c.byUser.latest.reportedOn) })}</span>
                                ) : (
                                  <span className="hint-text">{t.claims.noneYet}</span>
                                )}
                                {c.byUser.latest?.note && <span className="hint-text">{c.byUser.latest.note}</span>}
                              </div>
                            </div>
                            <ClaimStatusForm spaceId={spaceId} claimId={c.id} today={today} t={t} />
                          </div>
                        ))
                      )}
                    </div>
                    <PolicyActions spaceId={spaceId} policyId={p.id} ended={p.state === 'ended'} today={today} t={t} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="card wide-card" aria-labelledby="policy-form-title">
          <h2 id="policy-form-title">{t.form.title}</h2>
          <PolicyForm spaceId={spaceId} today={today} locale={locale} t={t} />
        </section>
      </div>
    </div>
  );
}
