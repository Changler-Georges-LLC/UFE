'use client';

import { DISPUTE_ADDABLE_KINDS, DISPUTE_OUTCOMES, DISPUTE_PARTIES, type DisputeAddableKind, type DisputeOutcome, type DisputeParty } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { disputeError } from '@/lib/credit';
import type { Messages } from '@/lib/i18n';

/**
 * US-113 / FR-256: the next step of a dispute — something sent (with when a reply is due), something
 * received, a note, a piece of evidence, or how it ended. Once it has ended, only notes.
 */
export function DisputeActions({ spaceId, disputeId, closed, today, t }: { spaceId: string; disputeId: string; closed: boolean; today: string; t: Messages['credit']['disputes'] }) {
  const id = useId();
  const router = useRouter();
  const a = t.add;
  const [kind, setKind] = useState<DisputeAddableKind>(closed ? 'note' : 'sent');
  const [occurredOn, setOccurredOn] = useState(today);
  const [party, setParty] = useState<DisputeParty>('bureau');
  const [summary, setSummary] = useState('');
  const [expectedBy, setExpectedBy] = useState('');
  const [evidenceSummary, setEvidenceSummary] = useState('');
  const [outcome, setOutcome] = useState<DisputeOutcome>('corrected');
  const [closing, setClosing] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function done(res: Response | null) {
    setBusy(false);
    if (res?.ok) {
      setSummary('');
      setExpectedBy('');
      setEvidenceSummary('');
      setClosing('');
      router.refresh();
      return;
    }
    setError(await disputeError(res, t));
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = { kind, occurredOn, party: kind === 'note' ? null : party, summary, expectedBy: kind === 'sent' && expectedBy ? expectedBy : null };
    await done(await fetch(`/v1/spaces/${spaceId}/credit/disputes/${disputeId}/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) }).catch(() => null));
  }

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    await done(
      await fetch(`/v1/spaces/${spaceId}/credit/disputes/${disputeId}/evidence`, {
        method: 'POST',
        headers: { 'content-type': file.type, 'x-filename': encodeURIComponent(file.name), 'x-occurred-on': occurredOn, 'x-summary': encodeURIComponent(evidenceSummary) },
        credentials: 'same-origin',
        body: file,
      }).catch(() => null),
    );
  }

  async function close(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    await done(await fetch(`/v1/spaces/${spaceId}/credit/disputes/${disputeId}/outcome`, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ outcome, occurredOn, summary: closing }) }).catch(() => null));
  }

  return (
    <details className="dispute-actions">
      <summary>{a.title}</summary>
      <form className="stack" onSubmit={add}>
        <div className="field-row">
          <div className="field">
            <label htmlFor={`${id}-kind`}>{a.kind}</label>
            <div className="input-row">
              <select id={`${id}-kind`} value={kind} onChange={(e) => setKind(e.target.value as DisputeAddableKind)}>
                {DISPUTE_ADDABLE_KINDS.filter((k) => !closed || k === 'note').map((k) => (
                  <option key={k} value={k}>
                    {t.kinds[k]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${id}-on`}>{a.occurredOn}</label>
            <div className="input-row">
              <input id={`${id}-on`} type="date" value={occurredOn} max={today} required onChange={(e) => setOccurredOn(e.target.value)} />
            </div>
          </div>
        </div>
        {kind !== 'note' && (
          <div className="field">
            <label htmlFor={`${id}-party`}>{a.party}</label>
            <div className="input-row">
              <select id={`${id}-party`} value={party} onChange={(e) => setParty(e.target.value as DisputeParty)}>
                {DISPUTE_PARTIES.filter((p) => p !== 'me').map((p) => (
                  <option key={p} value={p}>
                    {t.parties[p]}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        <div className="field">
          <label htmlFor={`${id}-summary`}>{a.summary}</label>
          <div className="input-row">
            <textarea id={`${id}-summary`} value={summary} maxLength={1000} rows={2} required onChange={(e) => setSummary(e.target.value)} />
          </div>
        </div>
        {kind === 'sent' && (
          <div className="field">
            <label htmlFor={`${id}-expected`}>{a.expectedBy}</label>
            <div className="input-row">
              <input id={`${id}-expected`} type="date" value={expectedBy} min={occurredOn} onChange={(e) => setExpectedBy(e.target.value)} />
            </div>
          </div>
        )}
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? a.saving : a.submit}
        </button>
      </form>
      {!closed && (
        <>
          <div className="stack">
            <div className="field">
              <label htmlFor={`${id}-evsum`}>{a.evidenceSummary}</label>
              <div className="input-row">
                <input id={`${id}-evsum`} value={evidenceSummary} maxLength={200} onChange={(e) => setEvidenceSummary(e.target.value)} />
              </div>
            </div>
            <label className="btn btn-ghost btn-small" htmlFor={`${id}-file`}>
              {a.evidence}
            </label>
            <input
              id={`${id}-file`}
              className="visually-hidden"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic,application/pdf"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void upload(f);
                e.target.value = '';
              }}
            />
          </div>
          <form className="stack" onSubmit={close} aria-label={a.close}>
            <p className="person-name">{a.close}</p>
            <div className="field">
              <label htmlFor={`${id}-outcome`}>{a.outcome}</label>
              <div className="input-row">
                <select id={`${id}-outcome`} value={outcome} onChange={(e) => setOutcome(e.target.value as DisputeOutcome)}>
                  {DISPUTE_OUTCOMES.map((o) => (
                    <option key={o} value={o}>
                      {t.outcomes[o]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor={`${id}-closing`}>{a.summary}</label>
              <div className="input-row">
                <textarea id={`${id}-closing`} value={closing} maxLength={1000} rows={2} required onChange={(e) => setClosing(e.target.value)} />
              </div>
            </div>
            <button type="submit" className="btn btn-ghost btn-small" disabled={busy}>
              {a.closeSubmit}
            </button>
          </form>
        </>
      )}
      {error && (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      )}
    </details>
  );
}
