'use client';

import type { TaxObligation } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';

type M = Messages['taxCalendar']['completion'];

/**
 * E17 / FR-188: the taxpayer marks an obligation done outside UFE — filed at the Oficina Virtual, say.
 * It is recorded as their report; UFE never says it filed or checked it.
 */
export function MarkDone({ spaceId, obligation, period, today, m }: { spaceId: string; obligation: TaxObligation; period: string; today: string; m: M }) {
  const router = useRouter();
  const ids = { date: useId(), note: useId() };
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/tax-calendar/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ obligation, period, completedOn: date, ...(note.trim() ? { note: note.trim() } : {}) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setOpen(false);
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setError((code && m.errors[code as keyof M['errors']]) || m.errors.generic);
  }

  if (!open) {
    return (
      <span className="settle-actions">
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
          {m.open}
        </button>
      </span>
    );
  }
  return (
    <form className="stack edit-record" noValidate onSubmit={onSubmit} aria-label={m.title}>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.date}>{m.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.note}>{m.note}</label>
          <div className="input-row">
            <input id={ids.note} maxLength={200} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
      </div>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <div className="settle-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? m.saving : m.save}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
          {m.cancel}
        </button>
      </div>
    </form>
  );
}
