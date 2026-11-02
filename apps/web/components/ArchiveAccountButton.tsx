'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Messages } from '@/lib/i18n';

/** FR-022: archive instead of delete, and undo it the same way. */
export function ArchiveAccountButton({
  spaceId,
  accountId,
  archived,
  m,
}: {
  spaceId: string;
  accountId: string;
  archived: boolean;
  m: Messages['moneyAccounts'];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function toggle() {
    setBusy(true);
    setFailed(false);
    const res = await fetch(`/v1/spaces/${spaceId}/accounts/${accountId}/${archived ? 'unarchive' : 'archive'}`, {
      method: 'POST',
      credentials: 'same-origin',
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) router.refresh();
    else setFailed(true);
  }

  return (
    <div className="stack">
      <button type="button" className="btn btn-ghost" onClick={toggle} disabled={busy}>
        {busy ? m.working : archived ? m.unarchive : m.archive}
      </button>
      {!archived && <p className="hint-text">{m.archiveHint}</p>}
      {failed && (
        <span className="error" role="alert">
          {m.errors.generic}
        </span>
      )}
    </div>
  );
}
