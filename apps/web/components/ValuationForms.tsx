'use client';

import { type Locale, VALUATION_METHODS, type ValuationMethod } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';
import type { ClassView } from '@/lib/valuation';

type M = Messages['valuation'];

async function send(res: Promise<Response>): Promise<{ ok: true } | { ok: false; code?: string }> {
  const r = await res.catch(() => null);
  if (r?.ok) return { ok: true };
  return { ok: false, code: ((await r?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code };
}

const body = (method: string, payload: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(payload) });
const errorText = (code: string | undefined, m: M) => m.errors[(code && code in m.errors ? code : 'generic') as keyof M['errors']];
const signed = (minor: string, currency: string, locale: Locale) => (minor.startsWith('-') ? formatMinor(minor, currency, locale) : `+${formatMinor(minor, currency, locale)}`);

function Message({ message }: { message: { ok: boolean; text: string } | null }) {
  return <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>;
}

/**
 * FR-281, FR-283: a method adopted for a class — dated today, with the reviewer named — and before that,
 * its consequence: what the class's stock would be worth and what would be posted today.
 */
export function MethodForm({ spaceId, classes, currency, locale, m }: { spaceId: string; classes: ClassView[]; currency: string; locale: Locale; m: M }) {
  const router = useRouter();
  const id = useId();
  const [classKey, setClassKey] = useState(classes[0]?.id ?? '');
  const chosen = classes.find((c) => (c.id ?? '') === classKey) ?? classes[0];
  const [method, setMethod] = useState<ValuationMethod>(chosen?.method === 'fifo' ? 'weighted_average' : 'fifo');
  const [reviewerName, setReviewerName] = useState('');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const consequence = chosen?.consequences.find((c) => c.method === method);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/valuation/methods`, body('POST', { classId: classKey || null, method, reviewerName, ...(reason.trim() ? { reason: reason.trim() } : {}) })));
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setMessage({ ok: true, text: m.form.done });
    setReason('');
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.form.title}</h2>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-class`}>{m.form.class}</label>
        <div className="input-row">
          <select id={`${id}-class`} value={classKey} onChange={(e) => setClassKey(e.target.value)}>
            {classes.map((c) => (
              <option key={c.id ?? 'none'} value={c.id ?? ''}>
                {c.name ?? m.noClass}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-method`}>{m.form.method}</label>
        <div className="input-row">
          <select id={`${id}-method`} value={method} onChange={(e) => setMethod(e.target.value as ValuationMethod)}>
            {VALUATION_METHODS.map((x) => (
              <option key={x} value={x}>
                {m.methods[x]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {/* US-122: the consequence, said before the choice is made. */}
      {consequence && (
        <p className="notice notice-info">
          {consequence.effectMinor === '0'
            ? m.form.previewNone
            : format(m.form.preview, { value: formatMinor(consequence.valueMinor, currency, locale), effect: signed(consequence.effectMinor, currency, locale) })}
        </p>
      )}
      <div className="field">
        <label htmlFor={`${id}-reviewer`}>{m.form.reviewer}</label>
        <div className="input-row">
          <input id={`${id}-reviewer`} required minLength={3} maxLength={120} value={reviewerName} onChange={(e) => setReviewerName(e.target.value)} />
        </div>
        <span className="hint-text">{m.form.reviewerHelp}</span>
      </div>
      <div className="field">
        <label htmlFor={`${id}-reason`}>{m.form.reason}</label>
        <div className="input-row">
          <input id={`${id}-reason`} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy || reviewerName.trim().length < 3}>
        {busy ? m.form.busy : m.form.submit}
      </button>
    </form>
  );
}

/** FR-281: a class of items, valued alike. */
export function ClassForm({ spaceId, m }: { spaceId: string; m: M }) {
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/item-classes`, body('POST', { name })));
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setMessage(null);
    setName('');
    router.refresh();
  }
  return (
    <form className="stack" onSubmit={submit}>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-name`}>{m.classForm.name}</label>
        <div className="input-row">
          <input id={`${id}-name`} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-ghost btn-small" disabled={busy}>
        {busy ? m.classForm.busy : m.classForm.submit}
      </button>
    </form>
  );
}

/** An item moves to a class — refused while it has stock and the classes' methods differ. */
export function AssignClass({ spaceId, item, classes, m }: { spaceId: string; item: { id: string; name: string; classId: string | null }; classes: { id: string; name: string }[]; m: M }) {
  const router = useRouter();
  const id = useId();
  const [classId, setClassId] = useState(item.classId ?? '');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/items/${item.id}/class`, body('PUT', { classId: classId || null })));
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setMessage(null);
    router.refresh();
  }
  return (
    <form className="stack" onSubmit={submit}>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-class`}>{format(m.classForm.assign, { item: item.name })}</label>
        <div className="input-row">
          <select id={`${id}-class`} value={classId} onChange={(e) => setClassId(e.target.value)}>
            <option value="">{m.classForm.none}</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <button type="submit" className="btn btn-ghost btn-small" disabled={busy || classId === (item.classId ?? '')}>
        {m.classForm.assignSubmit}
      </button>
    </form>
  );
}
