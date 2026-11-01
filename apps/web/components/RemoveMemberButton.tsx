'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { format, type Messages } from '@/lib/i18n';

/** FR-010: two steps, so one stray tap cannot remove someone. */
export function RemoveMemberButton({
  spaceId,
  userId,
  email,
  m,
}: {
  spaceId: string;
  userId: string;
  email: string;
  m: Messages['members'];
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function remove() {
    setBusy(true);
    setFailed(false);
    const res = await fetch(`/v1/spaces/${spaceId}/members/${userId}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    }).catch(() => null);
    if (res?.ok) {
      router.refresh();
      return;
    }
    setBusy(false);
    setFailed(true);
  }

  if (!confirming) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirming(true)}>
        {m.remove}
      </button>
    );
  }

  return (
    <div className="confirm" role="group" aria-label={format(m.removeConfirm, { email })}>
      <p className="confirm-text">
        <strong>{format(m.removeConfirm, { email })}</strong>
        <span className="hint-text">{m.removeHint}</span>
      </p>
      {failed && (
        <span className="error" role="alert">
          {m.removeError}
        </span>
      )}
      <div className="confirm-actions">
        <button type="button" className="btn btn-danger btn-small" onClick={remove} disabled={busy}>
          {busy ? m.removing : m.removeYes}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirming(false)} disabled={busy}>
          {m.removeNo}
        </button>
      </div>
    </div>
  );
}
