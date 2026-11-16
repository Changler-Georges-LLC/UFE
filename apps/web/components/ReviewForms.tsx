'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';

type M = Messages['review'];
type Option = { id: string; label: string };

async function post(url: string, payload: unknown): Promise<{ ok: true } | { ok: false; code?: string }> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(payload) }).catch(() => null);
  if (r?.ok) return { ok: true };
  return { ok: false, code: ((await r?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code };
}

const errorText = (code: string | undefined, m: M) => m.errors[(code && code in m.errors ? code : 'generic') as keyof M['errors']];

function Message({ message }: { message: { ok: boolean; text: string } | null }) {
  return <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>;
}

/** FR-307: a flag or a document request — about a month, an account, or the entry it was opened from. */
export function RaiseForm({ spaceId, months, accounts, entry, m }: { spaceId: string; months: string[]; accounts: Option[]; entry: Option | null; m: M }) {
  const router = useRouter();
  const id = useId();
  const [kind, setKind] = useState<'flag' | 'document_request'>('flag');
  const [about, setAbout] = useState<'month' | 'account' | 'entry'>(entry ? 'entry' : 'month');
  const [month, setMonth] = useState(months[0] ?? '');
  const [account, setAccount] = useState(accounts[0]?.id ?? '');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = about === 'month' ? { targetKind: 'month', month } : about === 'account' ? { targetKind: 'account', targetId: account } : { targetKind: 'entry', targetId: entry?.id };
    setBusy(true);
    const res = await post(`/v1/spaces/${spaceId}/review-items`, { kind, ...target, note });
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setNote('');
    setMessage({ ok: true, text: m.raise.done });
    router.refresh();
  }
  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.raise.title}</h2>
      <p className="hint-text">{m.raise.help}</p>
      <Message message={message} />
      <fieldset className="role-options">
        <legend>{m.raise.kind}</legend>
        {(['flag', 'document_request'] as const).map((k) => (
          <label key={k} className="role-option" data-checked={kind === k}>
            <input type="radio" name={`${id}-kind`} checked={kind === k} onChange={() => setKind(k)} />
            <span className="role-option-name">{m.kinds[k]}</span>
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor={`${id}-about`}>{m.raise.about}</label>
        <div className="input-row">
          <select id={`${id}-about`} value={about} onChange={(e) => setAbout(e.target.value as typeof about)}>
            <option value="month">{m.targets.month}</option>
            {accounts.length > 0 && <option value="account">{m.targets.account}</option>}
            {entry && <option value="entry">{format(m.targets.thisEntry, { entry: entry.label })}</option>}
          </select>
        </div>
      </div>
      {about === 'month' && (
        <div className="field">
          <label htmlFor={`${id}-month`}>{m.raise.month}</label>
          <div className="input-row">
            <select id={`${id}-month`} value={month} onChange={(e) => setMonth(e.target.value)}>
              {months.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      {about === 'account' && (
        <div className="field">
          <label htmlFor={`${id}-account`}>{m.raise.account}</label>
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
      <div className="field">
        <label htmlFor={`${id}-note`}>{m.raise.note}</label>
        <div className="input-row">
          <textarea id={`${id}-note`} required maxLength={1000} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.raise.busy : m.raise.submit}
      </button>
    </form>
  );
}

/** A comment, an answer (with the document, for a request), or taking it back — each only where allowed. */
export function ItemActions({
  spaceId,
  itemId,
  kind,
  can,
  documents,
  m,
}: {
  spaceId: string;
  itemId: string;
  kind: 'flag' | 'document_request';
  can: { comment: boolean; answer: boolean; withdraw: boolean };
  documents: Option[];
  m: M;
}) {
  const router = useRouter();
  const id = useId();
  const [comment, setComment] = useState('');
  const [answer, setAnswer] = useState('');
  const [attachment, setAttachment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (url: string, payload: unknown, reset: () => void) => {
    setBusy(true);
    const res = await post(url, payload);
    setBusy(false);
    if (!res.ok) return setError(errorText(res.code, m));
    setError(null);
    reset();
    router.refresh();
  };
  return (
    <div className="stack">
      {error && <span className="hint-text budget-over">{error}</span>}
      {can.comment && (
        <form className="stack" onSubmit={(e) => (e.preventDefault(), run(`/v1/spaces/${spaceId}/review-items/${itemId}/comments`, { body: comment }, () => setComment('')))}>
          <div className="field">
            <label htmlFor={`${id}-c`}>{m.item.comment}</label>
            <div className="input-row">
              <input id={`${id}-c`} required maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
            </div>
          </div>
          <button type="submit" className="btn btn-ghost btn-small" disabled={busy}>
            {m.item.commentSubmit}
          </button>
        </form>
      )}
      {can.answer && (
        <form className="stack" onSubmit={(e) => (e.preventDefault(), run(`/v1/spaces/${spaceId}/review-items/${itemId}/answer`, { answer, ...(attachment ? { attachmentId: attachment } : {}) }, () => setAnswer('')))}>
          <div className="field">
            <label htmlFor={`${id}-a`}>{m.item.answer}</label>
            <div className="input-row">
              <input id={`${id}-a`} required maxLength={1000} value={answer} onChange={(e) => setAnswer(e.target.value)} />
            </div>
          </div>
          {kind === 'document_request' && documents.length > 0 && (
            <div className="field">
              <label htmlFor={`${id}-d`}>{m.item.document}</label>
              <div className="input-row">
                <select id={`${id}-d`} value={attachment} onChange={(e) => setAttachment(e.target.value)}>
                  <option value="">{m.item.noDocument}</option>
                  {documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
            {m.item.answerSubmit}
          </button>
        </form>
      )}
      {can.withdraw && (
        <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => run(`/v1/spaces/${spaceId}/review-items/${itemId}/withdraw`, {}, () => undefined)}>
          {m.item.withdraw}
        </button>
      )}
    </div>
  );
}

/** FR-307: a month's close prepared for whoever may close it — nothing is locked by preparing. */
export function PrepareClose({ spaceId, months, m }: { spaceId: string; months: string[]; m: M }) {
  const router = useRouter();
  const id = useId();
  const [month, setMonth] = useState(months[0] ?? '');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="card wide-card stack"
      aria-labelledby={`${id}-title`}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const res = await post(`/v1/spaces/${spaceId}/close-preparations`, { month, ...(note.trim() ? { note: note.trim() } : {}) });
        setBusy(false);
        if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
        setNote('');
        setMessage({ ok: true, text: m.prepare.done });
        router.refresh();
      }}
    >
      <h2 id={`${id}-title`}>{m.prepare.title}</h2>
      <p className="hint-text">{m.prepare.help}</p>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-month`}>{m.prepare.month}</label>
        <div className="input-row">
          <select id={`${id}-month`} value={month} onChange={(e) => setMonth(e.target.value)}>
            {months.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-note`}>{m.prepare.note}</label>
        <div className="input-row">
          <textarea id={`${id}-note`} maxLength={1000} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.prepare.busy : m.prepare.submit}
      </button>
    </form>
  );
}

/** FR-308: open one client's business — its own books, on their own. */
export function OpenClient({ spaceId, label }: { spaceId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-ghost btn-small"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const r = await fetch('/v1/auth/session/space', { method: 'PUT', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ spaceId }) }).catch(() => null);
        setBusy(false);
        if (r?.ok) router.push('/revision');
      }}
    >
      {label}
    </button>
  );
}
