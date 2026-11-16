'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { WRITE_OFF_REASONS, type WriteOffReason } from '@/lib/sales';

/**
 * US-045 / FR-090: give up on an invoice, with a reason. Asked plainly, since it sends what is owed
 * to a bad-debt expense; the invoice stays in the history with its reason.
 */
export function WriteOffControl({ spaceId, saleId, reference, owed, m }: { spaceId: string; saleId: string; reference: string; owed: string; m: Messages['writeOff'] }) {
  const router = useRouter();
  const ids = { reason: useId(), note: useId() };
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<WriteOffReason>('customer_unreachable');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (reason === 'other' && !note.trim()) return setError(m.errors.note);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/sales/${saleId}/write-off`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ reason, ...(note.trim() ? { note: note.trim() } : {}) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setOpen(false);
      return router.refresh();
    }
    setError(m.errors.generic);
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)} aria-label={`${m.open}: ${reference}`}>
        {m.open}
      </button>
    );
  }
  return (
    <form className="settle-form" onSubmit={submit} noValidate>
      <p className="hint-text">{format(m.lead, { amount: owed })}</p>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <div className="field">
        <label htmlFor={ids.reason}>{m.reason}</label>
        <div className="input-row">
          <select id={ids.reason} value={reason} onChange={(e) => setReason(e.target.value as WriteOffReason)}>
            {WRITE_OFF_REASONS.map((r) => (
              <option key={r} value={r}>
                {m.reasons[r]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.note}>{reason === 'other' ? m.noteRequired : m.note}</label>
        <div className="input-row">
          <input id={ids.note} maxLength={200} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <div className="settle-actions">
        <button type="submit" className="btn btn-danger btn-small" disabled={busy}>
          {busy ? m.working : m.submit}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
          {m.cancel}
        </button>
      </div>
    </form>
  );
}
