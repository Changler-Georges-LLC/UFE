'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { bpsToPercentText, percentTextToBps } from '@/lib/obligations';

/** US-039 / AC-07.6: who carries what share of a household bill — 60/40, say — adding up to the whole. */
export function SharesEditor({
  spaceId,
  obligationId,
  shares,
  m,
}: {
  spaceId: string;
  obligationId: string;
  shares: { memberUserId: string; email: string; shareBps: number }[];
  m: Messages['obligations']['shares'];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(shares.map((s) => bpsToPercentText(s.shareBps)));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setError(null);
    const bps = values.map(percentTextToBps);
    if (bps.some((b) => b === null)) return setError(m.errors.percent);
    if (bps.reduce<number>((s, b) => s + (b ?? 0), 0) !== 10000) return setError(m.errors.whole);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/obligations/${obligationId}/shares`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ shares: shares.map((s, i) => ({ memberUserId: s.memberUserId, shareBps: bps[i] })) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setOpen(false);
      return router.refresh();
    }
    setError(m.errors.generic);
  }

  return (
    <span className="shares">
      <span className="hint-text block">{format(m.line, { list: shares.map((s) => `${s.email} ${bpsToPercentText(s.shareBps)}%`).join(' · ') })}</span>
      {!open ? (
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
          {m.edit}
        </button>
      ) : (
        <span className="settle-form shares-form">
          {shares.map((s, i) => (
            <label key={s.memberUserId} className="field">
              <span>{s.email}</span>
              <span className="input-row">
                <input
                  inputMode="decimal"
                  className="num"
                  value={values[i]}
                  onChange={(e) => setValues(values.map((v, j) => (j === i ? e.target.value : v)))}
                  aria-label={format(m.percentFor, { email: s.email })}
                />
                <span aria-hidden="true">%</span>
              </span>
            </label>
          ))}
          {error && (
            <span className="notice notice-error" role="alert">
              {error}
            </span>
          )}
          <span className="settle-actions">
            <button type="button" className="btn btn-primary btn-small" onClick={save} disabled={busy}>
              {m.save}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
              {m.cancel}
            </button>
          </span>
        </span>
      )}
    </span>
  );
}
