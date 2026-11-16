'use client';

import type { Locale } from '@ufe/shared';
import { useId, useState } from 'react';
import { sizeText } from '@/lib/documents';
import { format, type Messages } from '@/lib/i18n';

type M = Messages['evidence'];

/** US-063 / FR-127: choose the period, see what the package will hold, then download it. */
export function EvidencePackage({ spaceId, from: initialFrom, to: initialTo, today, locale, m }: { spaceId: string; from: string; to: string; today: string; locale: Locale; m: M }) {
  const ids = { from: useId(), to: useId() };
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [summary, setSummary] = useState<{ entries: number; documents: number; documentBytes: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function check() {
    setError(null);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/evidence/summary`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ from, to }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) return setSummary(((await res.json()) as { summary: { entries: number; documents: number; documentBytes: number } }).summary);
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setError((code && m.errors[code as keyof typeof m.errors]) || m.errors.generic);
  }

  return (
    <section className="card wide-card" aria-labelledby={`${ids.from}-title`}>
      <h2 id={`${ids.from}-title`}>{m.title}</h2>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.from}>{m.from}</label>
          <div className="input-row">
            <input
              id={ids.from}
              type="date"
              max={to}
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setSummary(null);
              }}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.to}>{m.to}</label>
          <div className="input-row">
            <input
              id={ids.to}
              type="date"
              min={from}
              max={today}
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setSummary(null);
              }}
            />
          </div>
        </div>
      </div>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {!summary ? (
        <button type="button" className="btn btn-primary" disabled={busy} onClick={check}>
          {busy ? m.checking : m.check}
        </button>
      ) : (
        <div className="stack">
          <p className="hint-text" role="status">
            {summary.entries === 0
              ? m.empty
              : format(m.summary, { entries: String(summary.entries), documents: String(summary.documents), size: sizeText(summary.documentBytes, locale) })}
          </p>
          <p className="hint-text">{m.contents}</p>
          <a className="btn btn-primary btn-block" href={`/evidencia/descargar?desde=${from}&hasta=${to}`} download>
            {m.download}
          </a>
        </div>
      )}
    </section>
  );
}
