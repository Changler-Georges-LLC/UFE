'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { sendJson } from '@/lib/api';
import { format, type Messages } from '@/lib/i18n';

/**
 * US-040: leave a household or business. Asked twice, since access ends at once; what you did there
 * stays on its record. Afterwards your own personal space is the active one.
 */
export function LeaveSpaceButton({ spaceId, spaceName, personalSpaceId, m }: { spaceId: string; spaceName: string; personalSpaceId: string | null; m: Messages['leave'] }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function leave() {
    setBusy(true);
    setFailed(false);
    const res = await fetch(`/v1/spaces/${spaceId}/leave`, { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    if (!res?.ok) {
      setBusy(false);
      return setFailed(true);
    }
    if (personalSpaceId) await sendJson('PUT', '/v1/auth/session/space', { spaceId: personalSpaceId });
    router.replace('/inicio');
    router.refresh();
  }

  return (
    <section className="card" aria-labelledby="leave-title">
      <h2 id="leave-title">{m.title}</h2>
      <p className="hint-text">{m.lead}</p>
      {failed && (
        <div className="notice notice-error" role="alert">
          {m.error}
        </div>
      )}
      {confirming ? (
        <div className="settle-actions">
          <button type="button" className="btn btn-danger" onClick={leave} disabled={busy}>
            {busy ? m.leaving : format(m.confirm, { space: spaceName })}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setConfirming(false)} disabled={busy}>
            {m.cancel}
          </button>
        </div>
      ) : (
        <button type="button" className="btn btn-ghost" onClick={() => setConfirming(true)}>
          {m.button}
        </button>
      )}
    </section>
  );
}
