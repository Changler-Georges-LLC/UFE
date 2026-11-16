'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';

/** US-055 / FR-110: reopen a closed month — owner only, with a reason; the snapshot stays as it was. */
export function ReopenMonthForm({ spaceId, closeId, lead, m }: { spaceId: string; closeId: string; lead: string; m: Messages['periodClose']['reopen'] }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (reason.trim().length < 10) return setError(m.errors.reason);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/periods/closes/${closeId}/reopen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ reason: reason.trim() }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) return router.refresh();
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setError(code === 'later_month_closed' ? m.errors.later_month_closed : m.errors.generic);
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
        {m.open}
      </button>
    );
  }
  return (
    <form className="settle-form" onSubmit={submit} noValidate>
      <p className="hint-text">{lead}</p>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <div className="field">
        <label htmlFor={id}>{m.reason}</label>
        <div className="input-row">
          <textarea id={id} maxLength={500} placeholder={m.reasonHint} value={reason} onChange={(e) => setReason(e.target.value)} />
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
