'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import { sendJson } from '@/lib/api';
import type { Messages } from '@/lib/i18n';

/** E31 / FR-306: a professional seat given a new end — counted from today, for the days chosen. */
export function ExtendSeat({ spaceId, userId, m }: { spaceId: string; userId: string; m: Messages['members'] }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState('90');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
        {m.seat.extend}
      </button>
    );
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 365) return setError(m.seat.daysInvalid);
    setBusy(true);
    const res = await sendJson('PUT', `/v1/spaces/${spaceId}/members/${userId}/seat`, { days: n });
    setBusy(false);
    if (!res.ok) return setError(m.seat.error);
    setOpen(false);
    setError(null);
    router.refresh();
  }
  return (
    <form className="stack" onSubmit={submit}>
      {error && <span className="hint-text budget-over">{error}</span>}
      <div className="field">
        <label htmlFor={`${id}-days`}>{m.seat.days}</label>
        <div className="input-row">
          <input id={`${id}-days`} inputMode="numeric" required value={days} onChange={(e) => setDays(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
        {busy ? m.seat.extending : m.seat.extendSubmit}
      </button>
    </form>
  );
}
