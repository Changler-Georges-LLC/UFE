import type { Locale } from '@ufe/shared';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { figureText } from '@/lib/rules';
import type { TaxDeterminationView } from '@/lib/tax-profile';

/** FR-175: the result, then why — each answer and the rule row it was matched to, with that row's sources. */
export function TaxDetermination({ d, t, rules, locale, actions }: { d: TaxDeterminationView; t: Messages['taxProfile']; rules: Messages['rules']; locale: Locale; actions?: Partial<Record<TaxDeterminationView['steps'][number]['question'], ReactNode>> }) {
  const question = (q: TaxDeterminationView['steps'][number]['question']) => t.questions[q].label;
  return (
    <div className="stack">
      {d.outcome === 'determined' && d.category ? (
        <p className="person-name">{format(t.determined, { category: t.categories[d.category] })}</p>
      ) : (
        <div className="notice notice-error" role="note">
          <p className="person-name">{t.indeterminate}</p>
          {d.unresolved && <p>{format(t.unresolved[d.unresolved.reason], { question: question(d.unresolved.question) })}</p>}
          <p>{t.channel}</p>
        </div>
      )}
      <h3 className="subhead">{t.why}</h3>
      <ol className="tax-steps">
        {d.steps.map((s) => (
          <li key={s.question} className="stack">
            <span className="hint-text">{question(s.question)}</span>
            <span className="person-name">{(t.questions[s.question].options as Record<string, string>)[s.answer] ?? s.answer}</span>
            {s.rule ? (
              <>
                <span>{format(t.ruleLine, { row: (rules.facts as Record<string, string>)[s.rule.row] ?? s.rule.row, meaning: figureText(s.rule.row, s.rule.value, rules, locale) })}</span>
                {s.rule.sources.map((src, i) => (
                  <span key={i} className="hint-text">
                    {src.url ? (
                      <a href={src.url} target="_blank" rel="noreferrer">
                        {format(t.source, { authority: src.authority, document: src.documentRef })}
                      </a>
                    ) : (
                      format(t.source, { authority: src.authority, document: src.documentRef })
                    )}{' '}
                    <span className={`tag ${src.confidence === 'official' ? 'tag-green' : 'tag-orange'}`}>{t.confidence[src.confidence]}</span>
                  </span>
                ))}
              </>
            ) : (
              <span className="hint-text">{t.noRule}</span>
            )}
            {actions?.[s.question]}
          </li>
        ))}
      </ol>
      <p className="hint-text">
        {format(t.ruleSet, { title: d.ruleSet.title, version: String(d.ruleSet.version) })} <Link href={`/reglas/${d.ruleSet.id}`}>{rules.open}</Link>
      </p>
    </div>
  );
}
