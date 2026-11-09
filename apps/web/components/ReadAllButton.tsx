'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** US-083: everything marked read at once. */
export function ReadAllButton({ label }: { label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-ghost btn-small"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await fetch('/v1/me/notifications/read-all', { method: 'POST', credentials: 'same-origin' }).catch(() => null);
        setBusy(false);
        router.refresh();
      }}
    >
      {label}
    </button>
  );
}
