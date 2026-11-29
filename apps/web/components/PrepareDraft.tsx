'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type { Messages } from '@/lib/i18n';

type M = Messages['declarationDraft'];

/** E18 / US-091: make a declaration draft from this month's estimate. It is a document, never a filing. */
export function PrepareDraft({ spaceId, period, m }: { spaceId: string; period: string; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef<string | null>(null);

  async function prepare() {
    setBusy(true);
    setError(null);
    key.current ??= crypto.randomUUID();
    const res = await fetch(`/v1/spaces/${spaceId}/declaration-drafts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ obligation: 'it1', period }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      const { draft } = (await res.json()) as { draft: { id: string } };
      key.current = null;
      return router.push(`/calendario-fiscal/borradores/${draft.id}`);
    }
    if (res?.status === 401) return router.replace('/entrar');
    key.current = null;
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setError((code && m.errors[code as keyof M['errors']]) || m.errors.generic);
  }

  return (
    <div className="stack">
      <p className="hint-text">{m.prepareHint}</p>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <span className="settle-actions">
        <button type="button" className="btn btn-primary btn-small" onClick={prepare} disabled={busy}>
          {busy ? m.preparing : m.prepare}
        </button>
      </span>
    </div>
  );
}
