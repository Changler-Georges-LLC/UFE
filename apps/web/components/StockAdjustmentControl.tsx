'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { ADJUSTMENT_REASONS, type AdjustmentReason, type ItemView, REASONS_THAT_ADD } from '@/lib/inventory';
import { parseQuantity, quantityText } from '@/lib/sales';

/**
 * US-048 / FR-097, RCP-23: stock adjusted with a mandatory reason — quantity and value move together,
 * and a shortfall goes to inventory shrinkage, where it can be seen.
 */
export function StockAdjustmentControl({
  spaceId,
  item,
  today,
  m,
  reasons,
}: {
  spaceId: string;
  item: ItemView;
  today: string;
  m: Messages['inventory']['adjust'];
  reasons: Messages['inventory']['reasons'];
}) {
  const router = useRouter();
  const ids = { direction: useId(), quantity: useId(), reason: useId(), note: useId(), date: useId() };
  const [open, setOpen] = useState(false);
  const [direction, setDirection] = useState<'down' | 'up'>('down');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState<AdjustmentReason>('damaged');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  // Only a recount finds stock; theft, damage and the rest only take it away.
  const choices = direction === 'up' ? REASONS_THAT_ADD : ADJUSTMENT_REASONS;

  function pickDirection(d: 'down' | 'up') {
    setDirection(d);
    if (d === 'up' && !REASONS_THAT_ADD.includes(reason)) setReason('count_correction');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const q = parseQuantity(quantity);
    if (q === null) return setError(m.errors.quantity);
    if (reason === 'other' && !note.trim()) return setError(m.errors.note_required);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/items/${item.id}/adjustments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ direction, quantity: quantityText(q), reason, adjustedOn: date, ...(note.trim() ? { note: note.trim() } : {}) }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setOpen(false);
      setQuantity('');
      setNote('');
      return router.refresh();
    }
    const body = (await res?.json().catch(() => null)) as { error?: { code?: string; details?: { onHand?: string } } } | null;
    const code = body?.error?.code;
    if (code === 'insufficient_stock') return setError(format(m.errors.insufficient_stock, { quantity: body?.error?.details?.onHand ?? '0', unit: item.unit }));
    setError((code && m.errors[code as keyof typeof m.errors]) || m.errors.generic);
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
      <fieldset className="segmented">
        <legend className="visually-hidden">{m.direction}</legend>
        {(['down', 'up'] as const).map((d) => (
          <span key={d}>
            <input id={`${ids.direction}-${d}`} type="radio" name={`adjust-${item.id}`} checked={direction === d} onChange={() => pickDirection(d)} />
            <label htmlFor={`${ids.direction}-${d}`}>{m.directions[d]}</label>
          </span>
        ))}
      </fieldset>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.quantity}>{format(m.quantity, { unit: item.unit })}</label>
          <div className="input-row">
            <input id={ids.quantity} inputMode="decimal" className="num" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.reason}>{m.reason}</label>
          <div className="input-row">
            <select id={ids.reason} value={reason} onChange={(e) => setReason(e.target.value as AdjustmentReason)}>
              {choices.map((r) => (
                <option key={r} value={r}>
                  {reasons[r]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.note}>{m.note}</label>
          <div className="input-row">
            <input id={ids.note} maxLength={200} autoComplete="off" placeholder={m.noteHint} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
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
