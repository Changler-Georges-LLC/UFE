'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { parseQuantity, quantityText } from '@/lib/sales';

type M = Messages['locations'];
type Place = { id: string; name: string };

async function post(url: string, payload: unknown, key?: string): Promise<{ ok: true } | { ok: false; code?: string }> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    credentials: 'same-origin',
    body: JSON.stringify(payload),
  }).catch(() => null);
  if (r?.ok) return { ok: true };
  return { ok: false, code: ((await r?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code };
}

const errorText = (code: string | undefined, m: M) => m.errors[(code && code in m.errors ? code : 'generic') as keyof M['errors']];

function Message({ message }: { message: { ok: boolean; text: string } | null }) {
  return <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>;
}

/** FR-285: a new place stock is kept. */
export function NewLocationForm({ spaceId, m }: { spaceId: string; m: M }) {
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await post(`/v1/spaces/${spaceId}/stock-locations`, { name });
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setMessage(null);
    setName('');
    router.refresh();
  }
  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.newLocation.title}</h2>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-name`}>{m.newLocation.name}</label>
        <div className="input-row">
          <input id={`${id}-name`} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.newLocation.busy : m.newLocation.submit}
      </button>
    </form>
  );
}

/** A place stops being used — once it is empty and nothing is on its way to it. */
export function ArchiveLocation({ spaceId, locationId, m }: { spaceId: string; locationId: string; m: M }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <span className="stack">
      {error && <span className="hint-text budget-over">{error}</span>}
      <button
        type="button"
        className="btn btn-ghost btn-small"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const res = await post(`/v1/spaces/${spaceId}/stock-locations/${locationId}/archive`, {});
          setBusy(false);
          if (!res.ok) return setError(errorText(res.code, m));
          router.refresh();
        }}
      >
        {m.archive}
      </button>
    </span>
  );
}

/** FR-286: goods sent from one place to another — in transit until received; no value moves. */
export function TransferForm({ spaceId, places, items, today, m }: { spaceId: string; places: Place[]; items: { id: string; name: string; unit: string }[]; today: string; m: M }) {
  const router = useRouter();
  const id = useId();
  const [itemId, setItemId] = useState(items[0]?.id ?? '');
  const [from, setFrom] = useState(places[0]?.id ?? '');
  const [to, setTo] = useState(places[1]?.id ?? '');
  const [quantity, setQuantity] = useState('');
  const [sentOn, setSentOn] = useState(today);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = parseQuantity(quantity);
    if (q === null) return setMessage({ ok: false, text: m.errors.quantity_invalid });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await post(`/v1/spaces/${spaceId}/stock-transfers`, { itemId, fromLocationId: from, toLocationId: to, quantity: quantityText(q), sentOn }, key.current);
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    key.current = null;
    setQuantity('');
    setMessage({ ok: true, text: m.transfer.done });
    router.refresh();
  }
  const select = (key: string, value: string, set: (v: string) => void, options: { id: string; name: string }[], label: string) => (
    <div className="field">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <div className="input-row">
        <select id={`${id}-${key}`} value={value} onChange={(e) => set(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.transfer.title}</h2>
      <Message message={message} />
      {select('item', itemId, setItemId, items, m.transfer.item)}
      {select('from', from, setFrom, places, m.transfer.from)}
      {select('to', to, setTo, places, m.transfer.to)}
      <div className="field">
        <label htmlFor={`${id}-q`}>{m.transfer.quantity}</label>
        <div className="input-row">
          <input id={`${id}-q`} inputMode="decimal" required value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-date`}>{m.transfer.date}</label>
        <div className="input-row">
          <input id={`${id}-date`} type="date" required max={today} value={sentOn} onChange={(e) => setSentOn(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy || from === to || !itemId}>
        {busy ? m.transfer.busy : m.transfer.submit}
      </button>
    </form>
  );
}

/** FR-286: the transfer arrives. */
export function ReceiveTransfer({ spaceId, transferId, m }: { spaceId: string; transferId: string; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="stack">
      {error && <span className="hint-text budget-over">{error}</span>}
      <button
        type="button"
        className="btn btn-ghost btn-small"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const res = await post(`/v1/spaces/${spaceId}/stock-transfers/${transferId}/receive`, {});
          setBusy(false);
          if (!res.ok) return setError(errorText(res.code, m));
          router.refresh();
        }}
      >
        {m.receive}
      </button>
    </span>
  );
}

/** FR-287: what was counted at a place, item by item; the variances are worked out against the books. */
export function CountForm({ spaceId, places, items, m }: { spaceId: string; places: Place[]; items: { id: string; name: string; unit: string }[]; m: M }) {
  const router = useRouter();
  const id = useId();
  const [locationId, setLocationId] = useState(places[0]?.id ?? '');
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lines = Object.entries(counted)
      .filter(([, v]) => v.trim() !== '')
      .map(([itemId, v]) => ({ itemId, counted: v.trim() === '0' ? '0' : quantityText(parseQuantity(v) ?? -1n) }));
    if (lines.length === 0 || lines.some((l) => l.counted.startsWith('-'))) return setMessage({ ok: false, text: m.errors.quantity_invalid });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await post(`/v1/spaces/${spaceId}/stock-counts`, { locationId, lines }, key.current);
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    key.current = null;
    setCounted({});
    setMessage(null);
    router.refresh();
  }
  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.count.title}</h2>
      <p className="hint-text">{m.count.help}</p>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-loc`}>{m.count.location}</label>
        <div className="input-row">
          <select id={`${id}-loc`} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {items.map((i) => (
        <div key={i.id} className="field">
          <label htmlFor={`${id}-${i.id}`}>{format(m.count.counted, { item: i.name, unit: i.unit })}</label>
          <div className="input-row">
            <input id={`${id}-${i.id}`} inputMode="decimal" value={counted[i.id] ?? ''} onChange={(e) => setCounted({ ...counted, [i.id]: e.target.value })} />
          </div>
        </div>
      ))}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.count.busy : m.count.submit}
      </button>
    </form>
  );
}

/** FR-287: a variance brought into the books, or kept with a reason in someone's words. */
export function ResolveLine({ spaceId, countId, itemId, m }: { spaceId: string; countId: string; itemId: string; m: M }) {
  const router = useRouter();
  const id = useId();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function act(action: 'adjust' | 'carry') {
    setBusy(true);
    const res = await post(`/v1/spaces/${spaceId}/stock-counts/${countId}/lines/${itemId}/resolve`, { action, ...(reason.trim() ? { reason: reason.trim() } : {}) });
    setBusy(false);
    if (!res.ok) return setError(errorText(res.code, m));
    router.refresh();
  }
  return (
    <span className="stack">
      {error && <span className="hint-text budget-over">{error}</span>}
      <div className="field">
        <label htmlFor={`${id}-reason`}>{m.reason}</label>
        <div className="input-row">
          <input id={`${id}-reason`} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      </div>
      <span className="confirm-actions">
        <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => act('adjust')}>
          {m.adjust}
        </button>
        <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => act('carry')}>
          {m.carry}
        </button>
      </span>
    </span>
  );
}
