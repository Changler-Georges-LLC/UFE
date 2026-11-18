'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type { Messages } from '@/lib/i18n';

type M = Messages['ecf'];

/** E19 / US-093: issue the e-CF of one recorded sale. The key is kept until an answer, so a retry is the same request. */
export function IssueEcf({ spaceId, saleId, m }: { spaceId: string; saleId: string; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const key = useRef<string | null>(null);

  async function onClick() {
    setMessage(null);
    setBusy(true);
    key.current ??= crypto.randomUUID();
    const res = await fetch(`/v1/spaces/${spaceId}/ecf-documents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ saleId }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setMessage({ ok: true, text: m.issued });
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    // No answer at all keeps the key: pressing again repeats the same request.
    if (res) key.current = null;
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setMessage({ ok: false, text: (code && m.errors[code as keyof M['errors']]) || m.errors.generic });
  }

  return (
    <div className="stack">
      <button type="button" className="btn btn-primary btn-small" onClick={onClick} disabled={busy}>
        {busy ? m.issuing : m.issue}
      </button>
      {message && (
        <p className={message.ok ? 'notice notice-success' : 'notice notice-error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
    </div>
  );
}
