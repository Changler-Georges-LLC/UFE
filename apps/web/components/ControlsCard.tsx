'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import type { ControlsView } from '@/lib/sales';

/**
 * US-046 / FR-091, FR-092: whether receivables and payables still equal their open invoices and bills.
 * A drift blocks every posting; once it is repaired, a re-check here resolves the incident.
 */
export function ControlsCard({ spaceId, view, money, canPost, m }: { spaceId: string; view: ControlsView; money: Record<string, string>; canPost: boolean; m: Messages['controls'] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = view.incidents.filter((i) => i.resolvedAt === null);

  async function recheck() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/controls/check`, { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(m.error);
    const next = (await res.json()) as ControlsView;
    if (next.blocked) setError(m.stillWrong);
    router.refresh();
  }

  return (
    <section className="card wide-card" aria-labelledby="controls-title">
      <h2 id="controls-title">{m.title}</h2>
      {view.blocked ? (
        <div className="notice notice-error" role="alert">
          <p>{m.blocked}</p>
          {open.map((i) => (
            <p key={i.id}>{format(m.drift, { control: m.names[i.control], ledger: money[`i:${i.id}:l`]!, open: money[`i:${i.id}:o`]! })}</p>
          ))}
        </div>
      ) : (
        <p className="hint-text">{m.ok}</p>
      )}
      <dl className="income-compare">
        {view.controls.map((c) => (
          <div key={c.control}>
            <dt>{m.names[c.control]}</dt>
            <dd className={`num${c.matches ? '' : ' budget-over'}`}>{money[c.control]}</dd>
          </div>
        ))}
      </dl>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      {view.blocked && canPost && (
        <button type="button" className="btn btn-primary btn-small" onClick={recheck} disabled={busy}>
          {busy ? m.checking : m.recheck}
        </button>
      )}
    </section>
  );
}
