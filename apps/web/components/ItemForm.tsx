'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { ITEM_KINDS, type ItemKind } from '@/lib/inventory';
import { parseAmountToMinor } from '@/lib/money';

/** US-047 / FR-095: an item — a name, how it is counted, a cost and a price; tracked or service-only. */
export function ItemForm({ spaceId, currency, locale, m }: { spaceId: string; currency: string; locale: Locale; m: Messages['inventory']['form'] }) {
  const router = useRouter();
  const ids = { name: useId(), unit: useId(), kind: useId(), cost: useId(), price: useId() };
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('');
  const [kind, setKind] = useState<ItemKind>('tracked');
  const [cost, setCost] = useState('');
  const [price, setPrice] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  // An empty amount is zero; anything typed must be a valid amount.
  const amount = (text: string) => (text.trim() === '' || text.trim() === '0' ? '0' : parseAmountToMinor(text, locale, currency));

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!name.trim()) return setMessage({ ok: false, text: m.errors.name });
    if (!unit.trim()) return setMessage({ ok: false, text: m.errors.unit });
    const costMinor = amount(cost);
    const priceMinor = amount(price);
    if (costMinor === null || priceMinor === null) return setMessage({ ok: false, text: m.errors.amount });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ name: name.trim(), unit: unit.trim(), kind, costMinor, priceMinor }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setMessage({ ok: true, text: format(m.saved, { name: name.trim() }) });
      setName('');
      setCost('');
      setPrice('');
      return router.refresh();
    }
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setMessage({ ok: false, text: code === 'item_name_taken' ? m.errors.item_name_taken : m.errors.generic });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="item-form-title">
      <h2 id="item-form-title">{m.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <fieldset className="segmented">
        <legend className="visually-hidden">{m.kind}</legend>
        {ITEM_KINDS.map((k) => (
          <span key={k}>
            <input id={`${ids.kind}-${k}`} type="radio" name="item-kind" checked={kind === k} onChange={() => setKind(k)} />
            <label htmlFor={`${ids.kind}-${k}`}>{m.kinds[k]}</label>
          </span>
        ))}
      </fieldset>
      <p className="hint-text">{m.kindHelp[kind]}</p>
      <div className="field">
        <label htmlFor={ids.name}>{m.name}</label>
        <div className="input-row">
          <input id={ids.name} maxLength={120} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.unit}>{m.unit}</label>
        <div className="input-row">
          <input id={ids.unit} maxLength={30} autoComplete="off" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder={m.unitHint} />
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.cost}>{m.cost}</label>
          <div className="input-row">
            <input id={ids.cost} inputMode="decimal" className="num" placeholder="0.00" value={cost} onChange={(e) => setCost(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.price}>{m.price}</label>
          <div className="input-row">
            <input id={ids.price} inputMode="decimal" className="num" placeholder="0.00" value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? m.submitting : m.submit}
      </button>
    </form>
  );
}
