'use client';

import { USER_REVOKE_REASONS, type UserRevokeReason } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';

/**
 * US-105 / FR-231: disconnecting is one action — asked once, with an optional reason, and done: the
 * permission is erased in that request. Not a support ticket.
 */
export function DisconnectButton({ spaceId, connectionId, provider, t }: { spaceId: string; connectionId: string; provider: string; t: Messages['connections'] }) {
  const id = useId();
  const router = useRouter();
  const d = t.disconnect;
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState<UserRevokeReason | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function disconnect() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/connections/${connectionId}/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ reason: reason || null }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setAsking(false);
      router.refresh();
    } else {
      setError(d.error);
    }
  }

  if (!asking) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setAsking(true)}>
        {d.button}
      </button>
    );
  }
  return (
    <div className="stack disconnect-confirm">
      <p>{format(d.confirm, { provider })}</p>
      <div className="field">
        <label htmlFor={`${id}-reason`}>{d.reason}</label>
        <div className="input-row">
          <select id={`${id}-reason`} value={reason} onChange={(e) => setReason(e.target.value as UserRevokeReason | '')}>
            <option value="">{d.noReason}</option>
            {USER_REVOKE_REASONS.map((r) => (
              <option key={r} value={r}>
                {t.reasons[r]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="confirm-actions">
        <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={disconnect}>
          {busy ? d.working : d.yes}
        </button>
        <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => setAsking(false)}>
          {d.cancel}
        </button>
      </div>
      {error && (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      )}
    </div>
  );
}
