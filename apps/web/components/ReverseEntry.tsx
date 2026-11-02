'use client';

import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { REVERSAL_REASONS, type ReversalReason } from '@/lib/ledger';

/**
 * US-011: a correction is a visible reversal with a reason, never an edit. Two steps, so one tap
 * cannot reverse anything.
 */
export function ReverseEntry({
  spaceId,
  entryId,
  description,
  m,
}: {
  spaceId: string;
  entryId: string;
  description: string;
  m: Messages['ledger']['reversal'];
}) {
  const router = useRouter();
  const ids = { reason: useId(), note: useId() };
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReversalReason>('duplicate');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per reversal attempt, kept across retries (FR-018).
  const key = useRef<string | null>(null);

  async function confirm() {
    key.current ??= crypto.randomUUID();
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/entries/${entryId}/reversal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ reason, ...(note.trim() ? { note: note.trim() } : {}) }),
    }).catch(() => null);
    if (res?.ok) {
      router.refresh();
      return;
    }
    const body = (await res?.json().catch(() => null)) as { error?: { code?: string } } | null;
    setBusy(false);
    if (body?.error?.code === 'entry_already_reversed') {
      setError(m.errors.already);
      router.refresh();
    } else {
      setError(m.errors.generic);
    }
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
        {m.button}
      </button>
    );
  }

  return (
    <div className="confirm" role="group" aria-label={format(m.title, { description })}>
      <p className="confirm-text">
        <strong>{format(m.title, { description })}</strong>
        <span className="hint-text">{m.lead}</span>
      </p>
      <div className="field">
        <label htmlFor={ids.reason}>{m.reason}</label>
        <div className="input-row">
          <select id={ids.reason} value={reason} onChange={(e) => setReason(e.target.value as ReversalReason)}>
            {REVERSAL_REASONS.map((r) => (
              <option key={r} value={r}>
                {m.reasons[r]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.note}>{m.note}</label>
        <div className="input-row">
          <input id={ids.note} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
        </div>
      </div>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
      <div className="confirm-actions">
        <button type="button" className="btn btn-danger btn-small" onClick={confirm} disabled={busy}>
          {busy ? m.working : m.confirm}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
          {m.cancel}
        </button>
      </div>
    </div>
  );
}
