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
        {s.standing === 'superseded' && <p className="notice notice-info">{t.supersededNote}</p>}
        {s.withdrawn && <p className="notice notice-error">{format(t.withdrawnNote, { date: day(s.withdrawn.at.slice(0, 10)), reason: s.withdrawn.reason })}</p>}
        {!s.reviewer && s.standing === 'current' && (
          <p className="notice notice-error" role="note">
            {t.unsignedNote}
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
            </div>
          ))}
        </dl>
        <p>
          <strong>{t.limitations}:</strong> {s.limitations}
        </p>
        <p className="hint-text">
          {s.reviewer ? format(t.signed, { name: s.reviewer.name, date: day(s.reviewer.reviewedOn) }) : t.unsigned} · {format(t.reviewDue, { date: day(s.reviewDueOn) })}
        </p>
      </section>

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
