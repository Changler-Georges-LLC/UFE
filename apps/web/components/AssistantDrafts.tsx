'use client';

import type { Locale } from '@ufe/shared';
import { type FormEvent, useId, useRef, useState } from 'react';
import { type AssistantDraft, type DraftResult, spendFromDraft } from '@/lib/assistant';
import { format, type Messages } from '@/lib/i18n';
import { minorToInput, parseAmountToMinor } from '@/lib/money';

type M = Messages['assistant'];
type Option = { id: string; label: string };

async function post(url: string, payload: unknown, key?: string): Promise<{ ok: true; data: unknown } | { ok: false; code?: string }> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    credentials: 'same-origin',
    body: JSON.stringify(payload),
  }).catch(() => null);
  if (r?.ok) return { ok: true, data: await r.json() };
  return { ok: false, code: ((await r?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code };
}

/**
 * E32 / US-134 / FR-312, FR-318: the person writes a purchase as they would say it; the assistant fills
 * in a draft; the person checks it, changes what they like, and records it themselves through the
 * ordinary purchase — or throws it away. Nothing is recorded by the assistant, at any confidence.
 */
export function AssistantDrafts({ spaceId, initial, payers, categories, currency, locale, m }: { spaceId: string; initial: AssistantDraft[]; payers: Option[]; categories: Option[]; currency: string; locale: Locale; m: M }) {
  const id = useId();
  const [text, setText] = useState('');
  const [drafts, setDrafts] = useState(initial);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await post(`/v1/spaces/${spaceId}/assistant/drafts`, { text, locale });
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: m.errors.generic });
    const r = res.data as DraftResult;
    if (r.draft) {
      setDrafts([r.draft, ...drafts]);
      setText('');
      setMessage(null);
    } else {
      setMessage({ ok: false, text: m.drafts.reasons[(r.reason ?? 'default') as keyof M['drafts']['reasons']] ?? m.drafts.reasons.default });
    }
  }

  return (
    <div className="stack-lg">
      <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
        <h2 id={`${id}-title`}>{m.drafts.title}</h2>
        <p className="hint-text">{m.drafts.help}</p>
        <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
        <div className="field">
          <label htmlFor={`${id}-text`}>{m.drafts.text}</label>
          <div className="input-row">
            <textarea id={`${id}-text`} required minLength={3} maxLength={300} rows={2} placeholder={m.drafts.placeholder} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? m.ask.busy : m.drafts.submit}
        </button>
      </form>
      {drafts.length > 0 && (
        <ul className="card-list">
          {drafts.map((d) => (
            <DraftCard key={d.id} spaceId={spaceId} draft={d} payers={payers} categories={categories} currency={currency} locale={locale} m={m} onDone={(text) => (setDrafts(drafts.filter((x) => x.id !== d.id)), setMessage({ ok: true, text }))} />
          ))}
        </ul>
      )}
    </div>
  );
}

function DraftCard({ spaceId, draft, payers, categories, currency, locale, m, onDone }: { spaceId: string; draft: AssistantDraft; payers: Option[]; categories: Option[]; currency: string; locale: Locale; m: M; onDone: (text: string) => void }) {
  const id = useId();
  const p = draft.proposal;
  const [payee, setPayee] = useState(p.payee ?? '');
  const [spentOn, setSpentOn] = useState(p.spentOn);
  const [amount, setAmount] = useState(minorToInput(p.amountMinor, locale, currency));
  const [payer, setPayer] = useState(p.paymentAccountId);
  const [category, setCategory] = useState(p.categoryAccountId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    if (!amountMinor) return setError(m.drafts.amountInvalid);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    // The person's own action, through the ordinary purchase route — the assistant records nothing.
    const spend = await post(`/v1/spaces/${spaceId}/spending`, spendFromDraft({ payee, spentOn, amountMinor, paymentAccountId: payer, categoryAccountId: category }), key.current);
    if (!spend.ok) {
      setBusy(false);
      return setError(m.drafts.recordFailed);
    }
    const spendId = (spend.data as { spend: { id: string } }).spend.id;
    await post(`/v1/spaces/${spaceId}/assistant/drafts/${draft.id}/converted`, { spendId });
    setBusy(false);
    onDone(m.drafts.recorded);
  }

  async function discard() {
    setBusy(true);
    const res = await post(`/v1/spaces/${spaceId}/assistant/drafts/${draft.id}/discard`, {});
    setBusy(false);
    if (!res.ok) return setError(m.errors.generic);
    onDone(m.drafts.discarded);
  }

  const select = (key: string, label: string, value: string, set: (v: string) => void, options: Option[]) => (
    <div className="field">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <div className="input-row">
        <select id={`${id}-${key}`} value={value} onChange={(e) => set(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );

  return (
    <li className="card wide-card">
      <form className="stack" onSubmit={record} aria-labelledby={`${id}-title`}>
        <div className="card-head">
          <h3 id={`${id}-title`}>{m.drafts.cardTitle}</h3>
          <span className="tag tag-orange">{m.drafts.notRecorded}</span>
        </div>
        <p className="hint-text">{format(m.drafts.youWrote, { text: draft.sourceText })}</p>
        {draft.confidence === 'low' && <p className="notice notice-info">{m.drafts.lowConfidence}</p>}
        {error && <p className="notice notice-error">{error}</p>}
        <div className="field">
          <label htmlFor={`${id}-payee`}>{m.drafts.payee}</label>
          <div className="input-row">
            <input id={`${id}-payee`} maxLength={120} value={payee} onChange={(e) => setPayee(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-date`}>{m.drafts.date}</label>
          <div className="input-row">
            <input id={`${id}-date`} type="date" required value={spentOn} onChange={(e) => setSpentOn(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-amount`}>{m.drafts.amount}</label>
          <div className="input-row">
            <input id={`${id}-amount`} inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        </div>
        {select('payer', m.drafts.payer, payer, setPayer, payers)}
        {select('category', m.drafts.category, category, setCategory, categories)}
        <span className="confirm-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {m.drafts.record}
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={discard}>
            {m.drafts.discard}
          </button>
        </span>
      </form>
    </li>
  );
}
