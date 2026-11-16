'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';

/** US-057 / FR-113: the month the fiscal year starts. */
export function FiscalYearForm({ spaceId, startMonth, m }: { spaceId: string; startMonth: number; m: Messages['yearReview'] }) {
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState(startMonth);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/periods/fiscal-year`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ startMonth: value }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setMessage({ ok: true, text: m.fiscal.saved });
      return router.refresh();
    }
    setMessage({ ok: false, text: res?.status === 403 ? m.fiscal.errors.forbidden : m.fiscal.errors.generic });
  }

  return (
    <form className="card" onSubmit={submit} noValidate>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={id}>{m.fiscal.label}</label>
        <div className="input-row">
          <select id={id} value={value} onChange={(e) => setValue(Number(e.target.value))}>
            {m.monthNames.map((name, i) => (
              <option key={name} value={i + 1}>
                {name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="hint-text">{m.fiscal.help}</p>
      <button type="submit" className="btn btn-ghost btn-block" disabled={busy || value === startMonth}>
        {m.fiscal.save}
      </button>
    </form>
  );
}
