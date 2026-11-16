'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';

type M = Messages['scenarios'];

async function post(url: string, payload: unknown): Promise<{ ok: true } | { ok: false; code?: string }> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(payload) }).catch(() => null);
  if (r?.ok) return { ok: true };
  return { ok: false, code: ((await r?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code };
}

const errorText = (code: string | undefined, m: M) => m.errors[(code && code in m.errors ? code : 'generic') as keyof M['errors']];

/** US-127 / FR-296: the forecast's inputs, as the person has set them, saved as a scenario of their own. */
export function SaveScenario({ spaceId, months, exclude, scale, m }: { spaceId: string; months: number; exclude: string[]; scale: Record<string, number>; m: M }) {
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await post(`/v1/spaces/${spaceId}/scenarios`, { name, months, exclude, scale });
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setName('');
    setMessage({ ok: true, text: m.saved });
    router.refresh();
  }
  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.saveTitle}</h2>
      <p className="hint-text">{m.saveHelp}</p>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={`${id}-name`}>{m.name}</label>
        <div className="input-row">
          <input id={`${id}-name`} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.busy : m.save}
      </button>
    </form>
  );
}

/** FR-296: the same scenario restated today, with the same inputs — a new version; the earlier ones stay. */
export function NewVersion({ spaceId, scenarioId, m }: { spaceId: string; scenarioId: string; m: M }) {
  const router = useRouter();
  const id = useId();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const res = await post(`/v1/spaces/${spaceId}/scenarios/${scenarioId}/versions`, note.trim() ? { note: note.trim() } : {});
        setBusy(false);
        if (!res.ok) return setError(errorText(res.code, m));
        setNote('');
        router.refresh();
      }}
    >
      {error && <span className="hint-text budget-over">{error}</span>}
      <div className="field">
        <label htmlFor={`${id}-note`}>{m.note}</label>
        <div className="input-row">
          <input id={`${id}-note`} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-ghost btn-small" disabled={busy}>
        {busy ? m.busy : m.newVersion}
      </button>
    </form>
  );
}
