'use client';

import { CLAIM_STATUSES, type ClaimStatus } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { insuranceError } from '@/lib/insurance';

/** US-114: renew a policy, record that it ended, or record a claim — folded until needed. */
export function PolicyActions({ spaceId, policyId, ended, today, t }: { spaceId: string; policyId: string; ended: boolean; today: string; t: Messages['insurance'] }) {
  const id = useId();
  const router = useRouter();
  const a = t.actions;
  const [renewEnds, setRenewEnds] = useState('');
  const [endedOn, setEndedOn] = useState(today);
  const [claim, setClaim] = useState({ claimNumber: '', incidentOn: today, description: '', status: 'filed' as ClaimStatus, reportedOn: today, note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(url: string, body: unknown) {
    setBusy(true);
    setError(null);
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setRenewEnds('');
      setClaim((c) => ({ ...c, claimNumber: '', description: '', note: '' }));
      router.refresh();
      return;
    }
    setError(await insuranceError(res, t));
  }

  return (
    <details className="dispute-actions">
      <summary>{a.title}</summary>
      {!ended && (
        <>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void send(`/v1/spaces/${spaceId}/insurance/${policyId}/renew`, { endsOn: renewEnds });
            }}
          >
            <div className="field">
              <label htmlFor={`${id}-renew`}>{a.renewEnds}</label>
              <div className="input-row">
                <input id={`${id}-renew`} type="date" value={renewEnds} required onChange={(e) => setRenewEnds(e.target.value)} />
              </div>
            </div>
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {a.renew}
            </button>
          </form>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void send(`/v1/spaces/${spaceId}/insurance/${policyId}/end`, { endedOn });
            }}
          >
            <div className="field">
              <label htmlFor={`${id}-ended`}>{a.endedOn}</label>
              <div className="input-row">
                <input id={`${id}-ended`} type="date" value={endedOn} max={today} required onChange={(e) => setEndedOn(e.target.value)} />
              </div>
            </div>
            <button type="submit" className="btn btn-ghost btn-small" disabled={busy}>
              {a.end}
            </button>
          </form>
        </>
      )}
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void send(`/v1/spaces/${spaceId}/insurance/${policyId}/claims`, { ...claim, claimNumber: claim.claimNumber || null, note: claim.note || null });
        }}
      >
        <p className="person-name">{a.claimTitle}</p>
        <div className="field-row">
          <div className="field">
            <label htmlFor={`${id}-incident`}>{a.incidentOn}</label>
            <div className="input-row">
              <input id={`${id}-incident`} type="date" value={claim.incidentOn} max={today} required onChange={(e) => setClaim({ ...claim, incidentOn: e.target.value })} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${id}-cnum`}>{a.claimNumber}</label>
            <div className="input-row">
              <input id={`${id}-cnum`} value={claim.claimNumber} maxLength={60} onChange={(e) => setClaim({ ...claim, claimNumber: e.target.value })} />
            </div>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-desc`}>{a.description}</label>
          <div className="input-row">
            <textarea id={`${id}-desc`} value={claim.description} minLength={3} maxLength={1000} rows={2} required onChange={(e) => setClaim({ ...claim, description: e.target.value })} />
          </div>
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor={`${id}-cstatus`}>{a.status}</label>
            <div className="input-row">
              <select id={`${id}-cstatus`} value={claim.status} onChange={(e) => setClaim({ ...claim, status: e.target.value as ClaimStatus })}>
                {CLAIM_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t.statuses[s]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${id}-creported`}>{a.reportedOn}</label>
            <div className="input-row">
              <input id={`${id}-creported`} type="date" value={claim.reportedOn} max={today} required onChange={(e) => setClaim({ ...claim, reportedOn: e.target.value })} />
            </div>
          </div>
        </div>
        <button type="submit" className="btn btn-ghost btn-small" disabled={busy}>
          {a.fileClaim}
        </button>
      </form>
      {error && (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      )}
    </details>
  );
}
