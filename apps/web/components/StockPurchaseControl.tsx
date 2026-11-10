'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import type { ItemView } from '@/lib/inventory';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { parseAmountToMinor } from '@/lib/money';
import { parseQuantity, quantityText } from '@/lib/sales';

/**
 * US-047 / RCP-21: stock bought and paid at once — the cost goes to inventory, not to an expense.
 * Bought on credit, it is a line of a supplier bill instead.
 */
export function StockPurchaseControl({
  spaceId,
  item,
  money,
  currency,
  today,
  locale,
  m,
  names,
  locations = [],
}: {
  spaceId: string;
  item: ItemView;
  /** FR-285: where it can arrive; asked only when there is more than one place. */
  locations?: { id: string; name: string }[];
  money: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: Messages['inventory']['purchase'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { quantity: useId(), cost: useId(), money: useId(), date: useId(), location: useId() };
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [open, setOpen] = useState(false);
  const [quantity, setQuantity] = useState('');
  const [cost, setCost] = useState('');
  const [account, setAccount] = useState(money.find((a) => a.moneyKind === 'cash')?.id ?? money[0]?.id ?? '');
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const q = parseQuantity(quantity);
    if (q === null) return setError(m.errors.quantity);
    const costMinor = parseAmountToMinor(cost, locale, currency);
    if (!costMinor) return setError(m.errors.cost);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/items/${item.id}/purchases`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ quantity: quantityText(q), costMinor, moneyAccountId: account, purchasedOn: date, ...(locations.length > 1 && locationId ? { locationId } : {}) }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setOpen(false);
      setQuantity('');
      setCost('');
      return router.refresh();
    }
    setError(m.errors.generic);
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)} aria-label={`${m.open}: ${item.name}`}>
        {m.open}
      </button>
    );
  }
  return (
    <form className="settle-form" onSubmit={submit} noValidate>
      <p className="hint-text">{m.lead}</p>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.quantity}>{format(m.quantity, { unit: item.unit })}</label>
          <div className="input-row">
            <input id={ids.quantity} inputMode="decimal" className="num" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.cost}>{m.cost}</label>
          <div className="input-row">
            <input id={ids.cost} inputMode="decimal" className="num" placeholder="0.00" value={cost} onChange={(e) => setCost(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.money}>{m.money}</label>
          <div className="input-row">
            <select id={ids.money} value={account} onChange={(e) => setAccount(e.target.value)}>
              {money.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a, names)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        {locations.length > 1 && (
          <div className="field">
            <label htmlFor={ids.location}>{m.location}</label>
            <div className="input-row">
              <select id={ids.location} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>
      <div className="settle-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? m.working : m.submit}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
          {m.cancel}
        </button>
      </div>
    </form>
  );
}
