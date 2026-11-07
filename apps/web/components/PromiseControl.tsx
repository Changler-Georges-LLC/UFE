'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';

/** US-043: the customer's word on when they will pay — set, moved or cleared; never a kinder bucket. */
export function PromiseControl({ spaceId, saleId, promisedOn, minDate, m }: { spaceId: string; saleId: string; promisedOn: string | null; minDate: string; m: Messages['ageing']['promise'] }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(promisedOn ?? '');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  async function save(value: string | null) {
    setBusy(true);
    setError(false);
    const res = await fetch(`/v1/spaces/${spaceId}/sales/${saleId}/promise`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ promisedOn: value }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(true);
    setOpen(false);
    router.refresh();
  }
  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
        {promisedOn ? m.move : m.set}
      </button>
    );
  }
  return (
    <span className="promise-control">
      <label htmlFor={id} className="visually-hidden">
        {m.label}
      </label>
      <input id={id} type="date" min={minDate} value={date} onChange={(e) => setDate(e.target.value)} />
      <button type="button" className="btn btn-primary btn-small" disabled={busy || !date} onClick={() => save(date)}>
        {m.save}
      </button>
      {promisedOn && (
        <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => save(null)}>
          {m.clear}
        </button>
      )}
      <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => setOpen(false)}>
        {m.cancel}
      </button>
      {error && (
        <span className="error" role="alert">
          {m.error}
        </span>
      )}
    </span>
  );
}
