'use client';

import { CLAIM_STATUSES, type ClaimStatus } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { insuranceError } from '@/lib/insurance';

/** US-114 / FR-259: the person reports a claim's status — as theirs, never as the insurer's. */
export function ClaimStatusForm({ spaceId, claimId, today, t }: { spaceId: string; claimId: string; today: string; t: Messages['insurance'] }) {
  const id = useId();
  const router = useRouter();
  const a = t.actions;
  const [status, setStatus] = useState<ClaimStatus>('in_review');
  const [reportedOn, setReportedOn] = useState(today);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/insurance/claims/${claimId}/statuses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ status, reportedOn, note: note || null }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setNote('');
      router.refresh();
      return;
    }
    setError(await insuranceError(res, t));
  }

  return (
    <details className="dispute-actions">
      <summary>{a.statusTitle}</summary>
      <form className="stack" onSubmit={submit}>
        <div className="field-row">
          <div className="field">
            <label htmlFor={`${id}-status`}>{a.status}</label>
            <div className="input-row">
              <select id={`${id}-status`} value={status} onChange={(e) => setStatus(e.target.value as ClaimStatus)}>
                {CLAIM_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t.statuses[s]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${id}-on`}>{a.reportedOn}</label>
            <div className="input-row">
              <input id={`${id}-on`} type="date" value={reportedOn} max={today} required onChange={(e) => setReportedOn(e.target.value)} />
            </div>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-note`}>{a.note}</label>
          <div className="input-row">
            <input id={`${id}-note`} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <button type="submit" className="btn btn-ghost btn-small" disabled={busy}>
          {a.addStatus}
        </button>
        {error && (
          <p role="alert" className="notice notice-error">
            {error}
          </p>
        )}
      </form>
    </details>
  );
}
