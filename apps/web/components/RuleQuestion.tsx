'use client';

import type { Locale } from '@ufe/shared';
import Link from 'next/link';
import { type FormEvent, useId, useState } from 'react';
import { type RuleAnswer, splitRefs } from '@/lib/assistant';
import { format, type Messages } from '@/lib/i18n';

type M = Messages['assistant'];

/**
 * E32 / US-133: a question about a rule. It is answered only from guidance a named reviewer checked, with
 * each source shown; otherwise it is refused plainly, with the institution that does decide.
 */
export function RuleQuestion({ spaceId, locale, m }: { spaceId: string; locale: Locale; m: M }) {
  const id = useId();
  const [question, setQuestion] = useState('');
  const [view, setView] = useState<RuleAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const day = (iso: string) => new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const r = await fetch(`/v1/spaces/${spaceId}/assistant/rule-answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ question, locale }),
    }).catch(() => null);
    setBusy(false);
    if (!r?.ok) {
      setView(null);
      return setError(m.errors.generic);
    }
    setView((await r.json()) as RuleAnswer);
  }

  return (
    <div className="stack-lg">
      <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
        <h2 id={`${id}-title`}>{m.rules.title}</h2>
        <p className="hint-text">{m.rules.help}</p>
        <div className="field">
          <label htmlFor={`${id}-q`}>{m.rules.question}</label>
          <div className="input-row">
            <textarea id={`${id}-q`} required minLength={3} maxLength={500} rows={3} value={question} onChange={(e) => setQuestion(e.target.value)} />
          </div>
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? m.ask.busy : m.rules.submit}
        </button>
      </form>

      <div role="status" aria-live="polite">
        {error && <p className="notice notice-error">{error}</p>}
        {view?.answer && (
          <section className="card wide-card stack" aria-labelledby={`${id}-answer`}>
            <h2 id={`${id}-answer`}>{view.question}</h2>
            <div className="assistant-answer stack">
              <span className="tag tag-blue">{m.rules.byAssistant}</span>
              <p>
                {splitRefs(view.answer.text).map((part, i) =>
                  'ref' in part ? (
                    <a key={i} href={`#${id}-${part.ref}`} className="citation">
                      {part.ref.slice(1)}
                    </a>
                  ) : (
                    <span key={i}>{part.text}</span>
                  ),
                )}
              </p>
            </div>
            <h3>{m.rules.sourcesTitle}</h3>
            <ol className="entries">
              {view.answer.sources.map((s) => (
                <li key={s.ref} id={`${id}-${s.ref}`} className="entry-row">
                  <span className="entry-main">
                    <span className="person-name">
                      <span className="citation">{s.ref.slice(1)}</span> <Link href={`/guias/${s.slug}`}>{s.title}</Link>
                    </span>
                    <span className="hint-text">{format(m.rules.reviewed, { name: s.reviewer.name, date: day(s.verifiedOn) })}</span>
                    {s.sources.map((src) => (
                      <a key={src.url} href={src.url} target="_blank" rel="noopener noreferrer" className="hint-text">
                        {src.title}
                      </a>
                    ))}
                  </span>
                </li>
              ))}
            </ol>
            <p className="hint-text">{m.rules.notAdvice}</p>
          </section>
        )}
        {view?.refusal && (
          <section className="card wide-card stack" aria-labelledby={`${id}-refusal`}>
            <h2 id={`${id}-refusal`}>{view.question}</h2>
            <p>{m.rules.refusals[view.refusal.reason as keyof M['rules']['refusals']] ?? m.rules.refusals.default}</p>
            <h3>{m.rules.askThem}</h3>
            <ul className="entries">
              {view.refusal.channels.map((c) => (
                <li key={c.url} className="entry-row">
                  <a href={c.url} target="_blank" rel="noopener noreferrer" className="person-name">
                    {c.name}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
