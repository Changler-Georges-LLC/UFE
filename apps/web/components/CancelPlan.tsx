'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { sendJson } from '@/lib/api';
import { format, type Messages } from '@/lib/i18n';

type M = Messages['plans']['cancel'];

/**
 * US-077 / FR-158: cancelling, by yourself — what it does is shown first (the day it takes effect, that
 * nothing more is charged, that nothing is deleted), then one more tap does it. Until that day, changing
 * your mind is one tap too.
 */
export function CancelPlan({ spaceId, cancelAt, plan, m, locale }: { spaceId: string; cancelAt: string | null; plan: string; m: M; locale: string }) {
  const router = useRouter();
  const [preview, setPreview] = useState<{ effectiveOn: string; immediate: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const day = (iso: string) => new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

  async function ask() {
    setError(false);
    const res = await fetch(`/v1/spaces/${spaceId}/subscription/cancellation`, { credentials: 'same-origin' }).catch(() => null);
    if (!res?.ok) return setError(true);
    setPreview(((await res.json()) as { cancellation: { effectiveOn: string; immediate: boolean } }).cancellation);
  }

  async function act(path: 'cancel' | 'resume') {
    setBusy(true);
    setError(false);
    const res = await sendJson('POST', `/v1/spaces/${spaceId}/subscription/${path}`, {});
    setBusy(false);
    if (!res.ok) return setError(true);
    setPreview(null);
    router.refresh();
  }

  if (cancelAt) {
    return (
      <div className="stack">
        <p className="notice notice-info">{format(m.cancelled, { plan, date: day(cancelAt) })}</p>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act('resume')}>
          {m.resume}
        </button>
        {error && <p className="notice notice-error">{m.error}</p>}
      </div>
    );
  }

  return (
    <div className="stack" id="cancelar">
      {!preview ? (
        <button type="button" className="btn btn-ghost" onClick={() => void ask()}>
          {m.start}
        </button>
      ) : (
        <div className="notice notice-error stack" role="alert">
          <strong>{m.confirmTitle}</strong>
          <span>{preview.immediate ? m.whatNow : format(m.what, { plan, date: day(preview.effectiveOn) })}</span>
          <span>{m.kept}</span>
          <div className="settle-actions">
            <button type="button" className="btn btn-danger btn-small" disabled={busy} onClick={() => void act('cancel')}>
              {busy ? m.working : m.confirm}
            </button>
            <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => setPreview(null)}>
              {m.keep}
            </button>
          </div>
        </div>
      )}
      {error && <p className="notice notice-error">{m.error}</p>}
    </div>
  );
}
