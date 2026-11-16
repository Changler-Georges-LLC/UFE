'use client';

import { DISPUTE_CLAIMS, type DisputeClaim } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { disputeError } from '@/lib/credit';
import type { Messages } from '@/lib/i18n';

/** US-113 / FR-256: opening a dispute — what is wrong, with whom, and since when. */
export function OpenDisputeForm({ spaceId, today, records, t }: { spaceId: string; today: string; records: { id: string; label: string; lenders: string[] }[]; t: Messages['credit']['disputes'] }) {
  const id = useId();
  const router = useRouter();
  const o = t.open;
  const [recordId, setRecordId] = useState('');
  const [lender, setLender] = useState('');
  const [claimKind, setClaimKind] = useState<DisputeClaim>('not_mine');
  const [claim, setClaim] = useState('');
  const [openedOn, setOpenedOn] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lenders = records.find((r) => r.id === recordId)?.lenders ?? [];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/credit/disputes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ recordId: recordId || null, lender, claimKind, claim, openedOn }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setLender('');
      setClaim('');
      router.refresh();
      return;
    }
    setError(await disputeError(res, t));
  }

  return (
    <form className="stack" onSubmit={submit}>
      {records.length > 0 && (
        <div className="field">
          <label htmlFor={`${id}-record`}>{o.fromRecord}</label>
          <div className="input-row">
            <select id={`${id}-record`} value={recordId} onChange={(e) => setRecordId(e.target.value)}>
              <option value="">{o.noRecord}</option>
              {records.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-lender`}>{o.lender}</label>
        <div className="input-row">
          <input id={`${id}-lender`} list={`${id}-lenders`} value={lender} maxLength={120} required onChange={(e) => setLender(e.target.value)} />
          <datalist id={`${id}-lenders`}>
            {lenders.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={`${id}-kind`}>{o.claimKind}</label>
          <div className="input-row">
            <select id={`${id}-kind`} value={claimKind} onChange={(e) => setClaimKind(e.target.value as DisputeClaim)}>
              {DISPUTE_CLAIMS.map((c) => (
                <option key={c} value={c}>
                  {t.claims[c]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-on`}>{o.openedOn}</label>
          <div className="input-row">
            <input id={`${id}-on`} type="date" value={openedOn} max={today} required onChange={(e) => setOpenedOn(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-claim`}>{o.claim}</label>
        <div className="input-row">
          <textarea id={`${id}-claim`} value={claim} minLength={3} maxLength={1000} rows={3} required onChange={(e) => setClaim(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? o.saving : o.submit}
      </button>
      {error && (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      )}
    </form>
  );
}
