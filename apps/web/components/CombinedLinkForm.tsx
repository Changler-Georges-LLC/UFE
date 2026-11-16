'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';

type M = Messages['combined'];
type Option = { id: string; label: string };

/** FR-300: a claim between the household and a business, declared so it is set aside rather than counted twice. */
export function CombinedLinkForm({ household, business, m }: { household: Option[]; business: Option[]; m: M }) {
  const router = useRouter();
  const id = useId();
  const [h, setH] = useState(household[0]?.id ?? '');
  const [b, setB] = useState(business[0]?.id ?? '');
  const [description, setDescription] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const r = await fetch('/v1/me/combined/links', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ householdAccountId: h, businessAccountId: b, description }),
    }).catch(() => null);
    setBusy(false);
    if (!r?.ok) {
      const code = ((await r?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
      return setMessage(m.errors[(code && code in m.errors ? code : 'generic') as keyof M['errors']]);
    }
    setMessage(null);
    setDescription('');
    router.refresh();
  }
  const select = (key: string, label: string, value: string, set: (v: string) => void, options: Option[]) => (
    <div className="field">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <div className="input-row">
        <select id={`${id}-${key}`} value={value} onChange={(e) => set(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.link.title}</h2>
      <p className="hint-text">{m.link.help}</p>
      {message && (
        <div role="alert" className="notice notice-error">
          {message}
        </div>
      )}
      {select('h', m.link.household, h, setH, household)}
      {select('b', m.link.business, b, setB, business)}
      <div className="field">
        <label htmlFor={`${id}-d`}>{m.link.description}</label>
        <div className="input-row">
          <input id={`${id}-d`} required maxLength={120} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy || !h || !b}>
        {busy ? m.link.busy : m.link.submit}
      </button>
    </form>
  );
}
