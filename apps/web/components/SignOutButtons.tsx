'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { forgetDevice } from '@/lib/native';
import { deviceQueue } from '@/lib/offline';
import { format } from '@/lib/i18n';

export function SignOutButtons({ m }: { m: Messages['account'] }) {
  const router = useRouter();
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  // US-073: entries kept offline are lost on sign-out, so it is said first, and asked again.
  const [unsent, setUnsent] = useState(0);
  const [warned, setWarned] = useState(false);
  useEffect(() => {
    void deviceQueue()
      ?.count()
      .then(setUnsent)
      .catch(() => setUnsent(0));
  }, []);

  async function signOut(everywhere: boolean) {
    if (unsent > 0 && !warned) {
      setWarned(true);
      return;
    }
    setWorking(true);
    setFailed(false);
    const res = await fetch(everywhere ? '/v1/auth/sessions/revoke-all' : '/v1/auth/session', {
      method: everywhere ? 'POST' : 'DELETE',
      credentials: 'same-origin',
    }).catch(() => null);
    // 401 means the session had already ended; either way the user is out.
    if (res && (res.ok || res.status === 401)) {
      // AC-13.6: nothing of this person stays on the device.
      await forgetDevice();
      router.replace('/entrar');
      router.refresh();
      return;
    }
    setWorking(false);
    setFailed(true);
  }

  return (
    <div className="stack">
      {warned && unsent > 0 && (
        <div className="notice notice-error" role="alert">
          {format(m.unsentWarning, { n: String(unsent) })}
        </div>
      )}
      {failed && (
        <div className="notice notice-error" role="alert">
          {m.error}
        </div>
      )}
      <button type="button" className="btn btn-primary btn-block" onClick={() => signOut(false)} disabled={working}>
        {working ? m.working : m.signOut}
      </button>
      <button type="button" className="btn btn-ghost btn-block" onClick={() => signOut(true)} disabled={working}>
        {m.signOutEverywhere}
      </button>
      <p className="hint-text">{m.signOutEverywhereHint}</p>
    </div>
  );
}
