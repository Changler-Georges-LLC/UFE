'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type { Messages } from '@/lib/i18n';

/** US-054 / FR-109: close the month — snapshot its statements and lock it. Said plainly before it happens. */
export function CloseMonthButton({ spaceId, month, label, confirm, m }: { spaceId: string; month: string; label: string; confirm: string; m: Messages['periodClose'] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef<string | null>(null);

  async function close() {
    setError(null);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/periods/closes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ month }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) return router.refresh();
    key.current = null;
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setError(code === 'close_blocked' ? m.errors.close_blocked : m.errors.generic);
  }

  return (
    <div className="stack">
      <p className="hint-text">{confirm}</p>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={close}>
        {busy ? m.closing : label}
      </button>
    </div>
  );
}
