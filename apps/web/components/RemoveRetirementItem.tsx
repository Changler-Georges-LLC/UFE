'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** US-115: a mistaken contribution or balance can be taken out — the person's own record. */
export function RemoveRetirementItem({ spaceId, kind, id, label }: { spaceId: string; kind: 'contributions' | 'balances'; id: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function remove() {
    setBusy(true);
    const res = await fetch(kind === 'contributions' ? `/v1/spaces/${spaceId}/retirement/contributions/${id}` : `/v1/spaces/${spaceId}/retirement/balances/${id}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
    setBusy(false);
    if (res?.ok) router.refresh();
  }
  return (
    <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={remove}>
      {label}
    </button>
  );
}
