import Link from 'next/link';
import { notFound } from 'next/navigation';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { dayFormatter, figureText, keyOrder, type RuleSet, STANDING_CLASS } from '@/lib/rules';
import { apiGetPublic } from '@/lib/session.server';

/**
 * US-101 / FR-219, FR-221: one rule set — each figure, the sources that cite it (authority, document,
 * the day it was read, how sure it is), what it does not cover, and whether it may still calculate.
 */
export default async function RuleSetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const locale = await getLocale();
  const t = MESSAGES[locale].rules;
  const res = await apiGetPublic<{ ruleSet: RuleSet }>(`/v1/rule-sets/${id}`);
  if (!res.ok) notFound();
  const s = res.data.ruleSet;
  const day = dayFormatter(locale);
  const byKey = keyOrder(s.domain);
  const figures = Object.entries(s.values).sort(([a], [b]) => byKey(a, b));
  const sources = [...s.sources].sort((a, b) => byKey(a.factKey, b.factKey));
  const lastSigner = (key: string) => s.reviews.find((v) => v.factKeys.includes(key))?.reviewerName ?? null;
  const label = (key: string) => (t.facts as Record<string, string>)[key] ?? key;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/reglas" className="back-link">
          {t.backToList}
        </Link>
        <p className="hint-text">{t.domains[s.domain]}</p>
        <h1>
          {s.title} <span className={`tag ${STANDING_CLASS[s.standing]}`}>{t.standing[s.standing]}</span>
        </h1>
        <p className="hint-text">
          {format(t.version, { n: String(s.version) })} · {s.effectiveTo ? format(t.span, { from: day(s.effectiveFrom), to: day(s.effectiveTo) }) : format(t.spanOpen, { from: day(s.effectiveFrom) })}
        </p>
        {s.standing === 'review_due' && (
          <p className="notice notice-error" role="alert">
            {format(t.reviewDueLate, { date: day(s.reviewDueOn) })}
          </p>
        )}
        {s.contained && (
          <p className="notice notice-error" role="alert">
            {t.contained}
          </p>
        )}
        {s.standing === 'superseded' && <p className="notice notice-info">{t.supersededNote}</p>}
        {s.withdrawn && <p className="notice notice-error">{format(t.withdrawnNote, { date: day(s.withdrawn.at.slice(0, 10)), reason: s.withdrawn.reason })}</p>}
        {s.unsignedFacts.length > 0 && s.standing === 'current' && (
          <p className="notice notice-error" role="note">
            {s.reviews.length > 0 ? t.partlySignedNote : t.unsignedNote}
          </p>
        )}
      </div>

      <section className="card wide-card" aria-labelledby="figures-title">
        <h2 id="figures-title">{t.figures}</h2>
        <dl className="rule-figures">
          {figures.map(([key, value]) => (
            <div key={key}>
              <dt>{label(key)}</dt>
              <dd className="num">{figureText(key, value, t, locale)}</dd>
              <dd className={`rule-figure-sign ${s.unsignedFacts.includes(key) ? 'is-unsigned' : ''}`}>{s.unsignedFacts.includes(key) ? t.figureUnsigned : format(t.figureSigned, { name: lastSigner(key)! })}</dd>
            </div>
          ))}
        </dl>
        <p>
          <strong>{t.limitations}:</strong> {s.limitations}
        </p>
        <p className="hint-text">
          {s.reviewer ? format(t.signedBy, { name: s.reviewer.name, credential: s.reviewer.credential, date: day(s.reviewer.reviewedOn) }) : t.unsigned} · {format(t.reviewDue, { date: day(s.reviewDueOn) })}
        </p>
      </section>

      {s.reviews.length > 0 && (
        <section className="card wide-card" aria-labelledby="reviews-title">
          <h2 id="reviews-title">{t.reviews}</h2>
          <ul className="entries">
            {s.reviews.map((v) => (
              <li key={v.id} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{v.reviewerName}</span>
                  <span className="hint-text">{v.reviewerCredential}</span>
                  <blockquote className="rule-scope">{v.scope}</blockquote>
                  <span className="hint-text">
                    {format(t.reviewCovers, { list: v.factKeys.map(label).join(', ') })} · {format(t.reviewDates, { date: day(v.reviewedOn), due: day(v.reviewDueOn) })}
                  </span>
                </span>
                <span className={`tag ${v.complete ? 'tag-green' : ''}`}>{v.complete ? t.reviewComplete : t.reviewPartial}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {s.incidents.length > 0 && (
        <section className="card wide-card" aria-labelledby="incidents-title">
          <h2 id="incidents-title">{t.incidents}</h2>
          <ul className="entries">
            {s.incidents.map((i) => (
              <li key={i.id} className="entry-row">
                <span className="entry-main">
                  <span className="hint-text">{format(t.incidentOpened, { date: day(i.openedAt.slice(0, 10)) })}</span>
                  <blockquote className="rule-scope">{i.defect}</blockquote>
                  {i.assessed && <span>{format(t.assessedNote, { date: day(i.assessed.at.slice(0, 10)), text: i.assessed.assessment })}</span>}
                  {i.assessed && !i.assessed.confirmed && <span className="hint-text">{t.noDefect}</span>}
                  {i.assessed?.confirmed && <span className="hint-text">{format(t.affected, { n: String(i.assessed.affectedFigures), spaces: String(i.assessed.affectedSpaces) })}</span>}
                  {i.notified && <span className="hint-text">{format(t.notifiedNote, { n: String(i.notified.people), date: day(i.notified.at.slice(0, 10)) })}</span>}
                  {i.corrected && (
                    <span className="hint-text">
                      {format(t.correctedNote, { n: String(i.corrected.figures), date: day(i.corrected.at.slice(0, 10)) })} <Link href={`/reglas/${i.corrected.correctionSetId}`}>{t.correctionLink}</Link>
                    </span>
                  )}
                  {i.reviewed && <span>{format(t.reviewNote, { date: day(i.reviewed.at.slice(0, 10)), text: i.reviewed.review })}</span>}
                  {i.late.length > 0 && <span className="figure-note">{format(t.late, { steps: i.late.map((x) => t.lateSteps[x]).join(', ') })}</span>}
                </span>
                <span className={`tag ${i.closed ? '' : 'tag-orange'}`}>{t.steps[i.step]}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card wide-card" aria-labelledby="sources-title">
        <h2 id="sources-title">{t.sources}</h2>
        <ul className="entries">
          {sources.map((src) => (
            <li key={src.id} className="entry-row">
              <span className="entry-main">
                <span className="person-name">{label(src.factKey)}</span>
                <span>{src.fact}</span>
                <span className="hint-text">
                  {src.authority} ·{' '}
                  {src.url ? (
                    <a href={src.url} target="_blank" rel="noopener noreferrer">
                      {src.documentRef}
                    </a>
                  ) : (
                    src.documentRef
                  )}{' '}
                  · {format(t.sourceRead, { date: day(src.retrievedOn) })}
                </span>
              </span>
              <span className={`tag ${src.confidence === 'official' ? 'tag-green' : 'tag-orange'}`}>{t.confidence[src.confidence]}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
