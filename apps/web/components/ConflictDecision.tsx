'use client';

import { CONFLICT_DECISIONS, type ConflictDecision as Decision } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';

/** US-108 / FR-242: which version is right — recorded with both figures as they stand; neither is changed. */
export function ConflictDecision({ spaceId, linkId, providerFactId, t }: { spaceId: string; linkId: string; providerFactId: string; t: Messages['connections']['compare'] }) {
  const id = useId();
  const router = useRouter();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: Decision) {
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/figure-conflicts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ linkId, providerFactId, decision, note: note.trim() || null }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      router.refresh();
      return;
    }
    const code = res ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
    setError(code === 'conflict_changed' ? t.changed : t.error);
    if (code === 'conflict_changed') router.refresh();
  }

  return (
    <div className="stack">
      <div className="field">
        <label htmlFor={id}>{t.note}</label>
        <div className="input-row">
          <input id={id} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <div className="confirm-actions">
        {CONFLICT_DECISIONS.map((d) => (
          <button key={d} type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => decide(d)}>
            {t.decisions[d]}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      )}
    </div>
  );
}
