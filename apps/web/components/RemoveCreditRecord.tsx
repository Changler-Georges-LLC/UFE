'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Messages } from '@/lib/i18n';

/** US-112: a recorded report is the person's to delete — asked once, then gone. */
export function RemoveCreditRecord({ spaceId, id, t }: { spaceId: string; id: string; t: Messages['credit']['records'] }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  async function remove() {
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/credit/${id}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
    setBusy(false);
    if (res?.ok) router.refresh();
  }

  if (!asking) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setAsking(true)}>
        {t.remove}
      </button>
    );
  }
  return (
    <div className="stack">
      <p>{t.removeConfirm}</p>
      <div className="confirm-actions">
        <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={remove}>
          {t.removeYes}
        </button>
        <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => setAsking(false)}>
          {t.cancel}
        </button>
      </div>
    </div>
  );
}
