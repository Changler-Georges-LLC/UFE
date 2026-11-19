'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import type { Messages } from '@/lib/i18n';

type M = Messages['ecf'];
type Failure = { error?: { code?: string; details?: { contingency?: keyof M['refusals'] } } } | null;

/** The refusal in words; an outage says why contingency was not open to it (AC-19.5). */
function failureText(body: Failure, m: M): string {
  const code = body?.error?.code;
  const text = (code && m.errors[code as keyof M['errors']]) || m.errors.generic;
  const refusal = body?.error?.details?.contingency;
  return refusal && m.refusals[refusal] ? `${text} ${m.refusals[refusal]}` : text;
}

/** E19 / US-093: issue the e-CF of one recorded sale. The key is kept until an answer, so a retry is the same request. */
export function IssueEcf({ spaceId, saleId, m }: { spaceId: string; saleId: string; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const key = useRef<string | null>(null);

  async function onClick() {
    setMessage(null);
    setBusy(true);
    key.current ??= crypto.randomUUID();
    const res = await fetch(`/v1/spaces/${spaceId}/ecf-documents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ saleId }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setMessage({ ok: true, text: m.issued });
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    // No answer at all keeps the key: pressing again repeats the same request.
    if (res) key.current = null;
    setMessage({ ok: false, text: failureText((await res?.json().catch(() => null)) as Failure, m) });
    // A refusal after the draft was made (an outage, an expired certificate) keeps the draft: show it.
    if (res) router.refresh();
  }

  return (
    <div className="stack">
      <button type="button" className="btn btn-primary btn-small" onClick={onClick} disabled={busy}>
        {busy ? m.issuing : m.issue}
      </button>
      {message && (
        <p className={message.ok ? 'notice notice-success' : 'notice notice-error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
    </div>
  );
}

/** E19 / US-094: ask the partner about a submission still waiting; the answer, or its absence, is said plainly. */
export function CheckEcfStatus({ spaceId, documentId, label, m }: { spaceId: string; documentId: string; label: string; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function onClick() {
    setMessage(null);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/ecf-documents/${documentId}/status`, { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    setBusy(false);
    if (res?.status === 401) return router.replace('/entrar');
    const body = (await res?.json().catch(() => null)) as ({ answer?: keyof M['answers'] } & NonNullable<Failure>) | null;
    if (res?.ok && body?.answer) {
      setMessage({ ok: body.answer === 'accepted' || body.answer === 'rejected', text: m.answers[body.answer] });
      return router.refresh();
    }
    setMessage({ ok: false, text: failureText(body, m) });
  }

  return (
    <div className="stack">
      <button type="button" className="btn btn-primary btn-small" onClick={onClick} disabled={busy}>
        {busy ? m.checking : label}
      </button>
      {message && (
        <p className={message.ok ? 'notice notice-success' : 'notice notice-info'} role="status">
          {message.text}
        </p>
      )}
    </div>
  );
}

/** E19 / US-095: carry on a draft that stopped — after a certificate renewal, or once the authority is back. */
export function ContinueEcf({ spaceId, documentId, m }: { spaceId: string; documentId: string; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function onClick() {
    setMessage(null);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/ecf-documents/${documentId}/continue`, { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    setBusy(false);
    if (res?.status === 401) return router.replace('/entrar');
    if (res?.ok) {
      setMessage({ ok: true, text: m.continued });
      return router.refresh();
    }
    setMessage({ ok: false, text: failureText((await res?.json().catch(() => null)) as Failure, m) });
  }

  return (
    <div className="stack">
      <button type="button" className="btn btn-primary btn-small" onClick={onClick} disabled={busy}>
        {busy ? m.continuing : m.continue}
      </button>
      {message && (
        <p className={message.ok ? 'notice notice-success' : 'notice notice-error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
    </div>
  );
}

/** E19 / US-096: correct an accepted invoice with a credit note for the whole sale; the original stays as it is. */
export function CorrectEcf({ spaceId, documentId, m }: { spaceId: string; documentId: string; m: M }) {
  const router = useRouter();
  const ids = { encf: useId(), reason: useId() };
  const [encf, setEncf] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!reason.trim()) return setMessage({ ok: false, text: m.errors.reason });
    setBusy(true);
    key.current ??= crypto.randomUUID();
    const res = await fetch(`/v1/spaces/${spaceId}/ecf-documents/${documentId}/corrections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ encf: encf.trim().toUpperCase(), reason: reason.trim() }),
    }).catch(() => null);
    setBusy(false);
    if (res?.status === 401) return router.replace('/entrar');
    if (res?.ok) {
      key.current = null;
      setMessage({ ok: true, text: m.corrected });
      return router.refresh();
    }
    if (res) key.current = null;
    setMessage({ ok: false, text: failureText((await res?.json().catch(() => null)) as Failure, m) });
    if (res) router.refresh();
  }

  return (
    <form className="stack" noValidate onSubmit={onSubmit} aria-label={m.correctTitle}>
      <div className="field">
        <label htmlFor={ids.encf}>{m.correctEncf}</label>
        <input id={ids.encf} value={encf} onChange={(e) => setEncf(e.target.value)} maxLength={13} autoComplete="off" spellCheck={false} inputMode="text" />
      </div>
      <div className="field">
        <label htmlFor={ids.reason}>{m.correctReason}</label>
        <input id={ids.reason} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
      </div>
      <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
        {busy ? m.correcting : m.correctSubmit}
      </button>
      {message && (
        <p className={message.ok ? 'notice notice-success' : 'notice notice-error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
    </form>
  );
}
