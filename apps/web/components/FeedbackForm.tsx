'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import { FEEDBACK_CATEGORIES, FEEDBACK_MAX_LENGTH, type FeedbackCategory } from '@/lib/feedback';
import { format, type Messages } from '@/lib/i18n';

type M = Messages['feedback'];

/** A person's message to the team, with the page they came from. */
export function FeedbackForm({ page, locale, m }: { page: string | null; locale: Locale; m: M }) {
  const router = useRouter();
  const ids = { category: useId(), message: useId(), contact: useId(), hint: useId() };
  const [category, setCategory] = useState<FeedbackCategory>('problem');
  const [message, setMessage] = useState('');
  const [contact, setContact] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResult(null);
    if (!message.trim()) return setResult({ ok: false, text: m.errors.empty });
    setBusy(true);
    const res = await fetch('/v1/me/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ category, message: message.trim(), locale, contactAllowed: contact, ...(page ? { page } : {}) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.status === 401) return router.replace('/entrar');
    if (res?.ok) {
      setMessage('');
      setResult({ ok: true, text: m.sent });
      return router.refresh();
    }
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setResult({ ok: false, text: (code && m.errors[code as keyof M['errors']]) || m.errors.generic });
  }

  return (
    <form className="card wide-card stack" noValidate onSubmit={onSubmit} aria-label={m.title}>
      <fieldset className="stack feedback-kinds">
        <legend>{m.category}</legend>
        {FEEDBACK_CATEGORIES.map((c) => (
          <div key={c} className="check-field">
            <input id={`${ids.category}-${c}`} type="radio" name={ids.category} value={c} checked={category === c} onChange={() => setCategory(c)} />
            <label htmlFor={`${ids.category}-${c}`}>{m.categories[c]}</label>
          </div>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor={ids.message}>{m.message}</label>
        <textarea id={ids.message} rows={6} maxLength={FEEDBACK_MAX_LENGTH} value={message} onChange={(e) => setMessage(e.target.value)} aria-describedby={ids.hint} />
        <span id={ids.hint} className="hint-text">
          {m.messageHint} {format(m.counter, { n: String(message.length), max: String(FEEDBACK_MAX_LENGTH) })}
        </span>
      </div>
      {page && <p className="hint-text">{format(m.page, { page })}</p>}
      <div className="check-field">
        <input id={ids.contact} type="checkbox" checked={contact} onChange={(e) => setContact(e.target.checked)} />
        <label htmlFor={ids.contact}>{m.contact}</label>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.sending : m.send}
      </button>
      {result && (
        <p className={`notice ${result.ok ? 'notice-success' : 'notice-error'}`} role={result.ok ? 'status' : 'alert'}>
          {result.text}
        </p>
      )}
    </form>
  );
}
