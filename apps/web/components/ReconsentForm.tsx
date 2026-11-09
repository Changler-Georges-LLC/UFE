'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { CONSENT_ERRORS } from '@/lib/connections';
import type { Messages } from '@/lib/i18n';

/** US-105 / AC-22.2: agreeing to the changed notice — the version shown is the version sent. */
export function ReconsentForm({ spaceId, connectionId, noticeVersion, t }: { spaceId: string; connectionId: string; noticeVersion: string; t: Messages['connections'] }) {
  const id = useId();
  const router = useRouter();
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/connections/${connectionId}/reconsent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ noticeVersion, accepted: true }),
    }).catch(() => null);
    if (res?.ok) {
      router.push('/conexiones');
      router.refresh();
      return;
    }
    setBusy(false);
    const code = res ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
    const known = CONSENT_ERRORS.find((k) => k === code);
    setError(known ? t.consent.errors[known] : t.consent.errors.generic);
    // A notice that changed again is shown as it now reads.
    if (code === 'notice_changed') router.refresh();
  }

  return (
    <form onSubmit={submit}>
      <div className="check-field">
        <input id={`${id}-accept`} type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
        <label htmlFor={`${id}-accept`}>{t.consent.accept}</label>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={!accepted || busy}>
        {busy ? t.reconsent.submitting : t.reconsent.submit}
      </button>
      {error && (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      )}
    </form>
  );
}
