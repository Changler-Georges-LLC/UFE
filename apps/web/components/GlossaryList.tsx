'use client';

import type { Locale } from '@ufe/shared';
import { useId, useMemo, useState } from 'react';
import { format } from '@/lib/i18n';

export interface GlossaryTerm {
  id: string;
  term: string;
  group: 'accounting' | 'dominican' | 'ufe';
  definition: string;
  inUfe: string | null;
}

const GROUPS = ['accounting', 'dominican', 'ufe'] as const;

/** Lower case, no accents: "conciliacion" finds "Conciliación". */
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** The glossary, searchable by term or definition, grouped by what the terms are about. */
export function GlossaryList({
  terms,
  locale,
  m,
}: {
  terms: GlossaryTerm[];
  locale: Locale;
  m: { search: string; none: string; inUfe: string; count: string; groups: Record<(typeof GROUPS)[number], string> };
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const shown = useMemo(() => {
    const q = fold(query.trim());
    return q ? terms.filter((t) => fold(`${t.term} ${t.definition} ${t.inUfe ?? ''}`).includes(q)) : terms;
  }, [terms, query]);
  return (
    <div className="stack-lg" lang={locale === 'es' ? 'es-DO' : locale}>
      <div className="field glossary-search">
        <label htmlFor={id}>{m.search}</label>
        <input id={id} type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
        <span className="hint-text" aria-live="polite">
          {format(m.count, { n: String(shown.length) })}
        </span>
      </div>
      {shown.length === 0 && <p className="hint-text">{m.none}</p>}
      {GROUPS.filter((g) => shown.some((t) => t.group === g)).map((g) => (
        <section key={g} className="card wide-card" aria-labelledby={`g-${g}`}>
          <h2 id={`g-${g}`}>{m.groups[g]}</h2>
          <dl className="glossary">
            {shown
              .filter((t) => t.group === g)
              .map((t) => (
                <div key={t.id} id={t.id} className="glossary-item">
                  <dt>{t.term}</dt>
                  <dd>
                    <p>{t.definition}</p>
                    {t.inUfe && (
                      <p className="hint-text">
                        <strong>{m.inUfe}:</strong> {t.inUfe}
                      </p>
                    )}
                  </dd>
                </div>
              ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
