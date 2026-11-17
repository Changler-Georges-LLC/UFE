import Link from 'next/link';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { dayFormatter, RULE_DOMAINS, type RuleSet, STANDING_CLASS } from '@/lib/rules';
import { apiGetPublic } from '@/lib/session.server';

/**
 * US-101 / FR-219: the Dominican rates, caps and scales every calculation is drawn from, by domain
 * and version — each with its dates, its standing, and whether a professional has signed it.
 */
export default async function RulesPage() {
  const locale = await getLocale();
  const t = MESSAGES[locale].rules;
  const res = await apiGetPublic<{ ruleSets: RuleSet[] }>('/v1/rule-sets');
  const sets = res.ok ? res.data.ruleSets : [];
  const day = dayFormatter(locale);
  const unsigned = sets.some((s) => s.standing === 'current' && s.unsignedFacts.length > 0);

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      {unsigned && (
        <p className="notice notice-error" role="note">
          {t.unsignedNote}
        </p>
      )}
      {sets.length === 0 ? (
        <p className="notice notice-info">{t.none}</p>
      ) : (
        <div className="stack-lg">
          {RULE_DOMAINS.filter((d) => sets.some((s) => s.domain === d)).map((d) => (
            <section key={d} className="card wide-card" aria-labelledby={`domain-${d}`}>
              <h2 id={`domain-${d}`}>{t.domains[d]}</h2>
              <ul className="entries">
                {sets
                  .filter((s) => s.domain === d)
                  .map((s) => (
                    <li key={s.id} className="entry-row">
                      <span className="entry-main">
                        <Link href={`/reglas/${s.id}`} className="person-name">
                          {s.title}
                        </Link>
                        <span className="hint-text">
                          {format(t.version, { n: String(s.version) })} · {s.effectiveTo ? format(t.span, { from: day(s.effectiveFrom), to: day(s.effectiveTo) }) : format(t.spanOpen, { from: day(s.effectiveFrom) })}
                        </span>
                        <span className="hint-text">{s.reviewer ? format(t.signed, { name: s.reviewer.name, date: day(s.reviewer.reviewedOn) }) : s.reviews.length > 0 ? t.partlySigned : t.unsigned}</span>
                      </span>
                      <span className={`tag ${STANDING_CLASS[s.standing]}`}>{t.standing[s.standing]}</span>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
