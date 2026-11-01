'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function RevokeInvitationButton({
  spaceId,
  invitationId,
  label,
  working,
}: {
  spaceId: string;
  invitationId: string;
  label: string;
  working: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function revoke() {
    setBusy(true);
    await fetch(`/v1/spaces/${spaceId}/invitations/${invitationId}`, { method: 'DELETE', credentials: 'same-origin' }).catch(
      () => null,
    );
    // Whatever happened, the list is redrawn from the API's answer.
    router.refresh();
    setBusy(false);
  }

  return (
    <button type="button" className="btn btn-ghost btn-small" onClick={revoke} disabled={busy}>
      {busy ? working : label}
    </button>
  );
}
