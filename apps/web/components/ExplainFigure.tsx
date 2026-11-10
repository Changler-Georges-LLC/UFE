'use client';

import { EXPLAINABLE_FIGURES, type ExplainableFigure, type Locale } from '@ufe/shared';
import Link from 'next/link';
import { type FormEvent, useId, useState } from 'react';
import { evidenceHref, type ExplainView, splitCitations } from '@/lib/assistant';
import { format, type Messages } from '@/lib/i18n';

type M = Messages['assistant'];

/**
 * E32 / US-132: ask for a figure to be explained. The figure and its records come from UFE; only the
 * sentences come from the assistant, marked as such, with each citation a link to its record.
 */
export function ExplainFigure({ spaceId, accounts, initial, locale, names, m }: { spaceId: string; accounts: { id: string; label: string }[]; initial: ExplainableFigure; locale: Locale; names: Record<string, string>; m: M }) {
  const id = useId();
  const [figure, setFigure] = useState<ExplainableFigure>(initial);
  const [account, setAccount] = useState(accounts[0]?.id ?? '');
  const [view, setView] = useState<ExplainView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const r = await fetch(`/v1/spaces/${spaceId}/assistant/explanations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ figure, locale, ...(figure === 'account_balance' ? { accountId: account } : {}) }),
    }).catch(() => null);
    setBusy(false);
    if (!r?.ok) {
      setView(null);
      return setError(m.errors.generic);
    }
    setView((await r.json()) as ExplainView);
  }

  // A built-in account is shown by its name in the reader's language.
  const labelOf = (e: ExplainView['evidence'][0]) => (e.templateKey && names[e.templateKey]) || e.label;
  const byRef = new Map(view?.evidence.map((e) => [e.ref, e]) ?? []);
  return (
    <div className="stack-lg">
      <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
        <h2 id={`${id}-title`}>{m.ask.title}</h2>
        <div className="field">
          <label htmlFor={`${id}-figure`}>{m.ask.figure}</label>
          <div className="input-row">
            <select id={`${id}-figure`} value={figure} onChange={(e) => setFigure(e.target.value as ExplainableFigure)}>
              {EXPLAINABLE_FIGURES.filter((f) => f !== 'account_balance' || accounts.length > 0).map((f) => (
                <option key={f} value={f}>
                  {m.figures[f]}
                </option>
              ))}
            </select>
          </div>
        </div>
        {figure === 'account_balance' && (
          <div className="field">
            <label htmlFor={`${id}-account`}>{m.ask.account}</label>
            <div className="input-row">
              <select id={`${id}-account`} value={account} onChange={(e) => setAccount(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? m.ask.busy : m.ask.submit}
        </button>
      </form>

      <div role="status" aria-live="polite">
        {error && <p className="notice notice-error">{error}</p>}
        {view && (
          <section className="card wide-card stack" aria-labelledby={`${id}-answer`}>
            <h2 id={`${id}-answer`}>{view.figure.label}</h2>
            <p className="net-worth-figure num">{view.figure.value}</p>
            <p className="hint-text">{format(m.answer.computedBy, { date: view.figure.asOf })}</p>
            {view.outcome === 'answered' && view.explanation ? (
              <div className="assistant-answer stack">
                <span className="tag tag-blue">{m.answer.byAssistant}</span>
                <p>
                  {splitCitations(view.explanation.text).map((part, i) =>
                    'ref' in part ? (
                      <a key={i} href={`#${id}-${part.ref}`} className="citation" title={byRef.get(part.ref) ? labelOf(byRef.get(part.ref)!) : undefined}>
                        {part.ref.slice(1)}
                      </a>
                    ) : (
                      <span key={i}>{part.text}</span>
                    ),
                  )}
                </p>
              </div>
            ) : (
              <p className="notice notice-info">{m.outcomes[view.outcome as keyof M['outcomes']]}{view.reason && view.outcome === 'withheld' ? ` ${m.reasons[view.reason as keyof M['reasons']] ?? ''}` : ''}</p>
            )}
            <h3>{m.answer.records}</h3>
            <ol className="entries">
              {view.evidence.map((e) => {
                const href = evidenceHref(e);
                return (
                  <li key={e.ref} id={`${id}-${e.ref}`} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">
                        <span className="citation">{e.ref.slice(1)}</span> {href ? <Link href={href}>{labelOf(e)}</Link> : labelOf(e)}
                      </span>
                      {e.date && <span className="hint-text">{e.date}</span>}
                    </span>
                    <span className="num entry-amount">{e.value}</span>
                  </li>
                );
              })}
            </ol>
          </section>
        )}
      </div>
    </div>
  );
}
