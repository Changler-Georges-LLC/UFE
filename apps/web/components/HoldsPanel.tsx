'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import type { HoldView } from '@/lib/available';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

/** FR-034: holds are named, dated reductions with an expiry; adding or releasing one moves no balance. */
export function HoldsPanel({
  spaceId,
  currency,
  today,
  holds,
  canEdit,
  locale,
  m,
}: {
  spaceId: string;
  currency: string;
  today: string;
  holds: HoldView[];
  canEdit: boolean;
  locale: Locale;
  m: Messages['available']['holds'];
}) {
  const router = useRouter();
  const ids = { name: useId(), amount: useId(), date: useId() };
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [expiresOn, setExpiresOn] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const key = useRef<string | null>(null);
  const fmt = (minor: string) => formatMinor(minor, currency, locale);
  const dates = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { dateStyle: 'medium', timeZone: 'UTC' });

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    if (!name.trim()) return setError(m.errors.name);
    if (!amountMinor) return setError(m.errors.amount);
    if (expiresOn < today) return setError(m.errors.date);
    setError(null);
    key.current ??= crypto.randomUUID();
    setBusy('add');
    const res = await fetch(`/v1/spaces/${spaceId}/holds`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ name: name.trim(), amountMinor, expiresOn }),
    }).catch(() => null);
    setBusy(null);
    if (res?.ok) {
      key.current = null;
      setName('');
      setAmount('');
      router.refresh();
    } else {
      setError(m.errors.generic);
    }
  }

  async function release(id: string) {
    setBusy(id);
    await fetch(`/v1/spaces/${spaceId}/holds/${id}/release`, { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    setBusy(null);
    router.refresh();
  }

  return (
    <section className="card wide-card" aria-labelledby="holds-title">
      <h2 id="holds-title">{m.title}</h2>
      <p className="hint-text">{m.lead}</p>
      {holds.length > 0 && (
        <ul className="entries">
          {holds.map((h) => (
            <li key={h.id}>
              <span className="entry-main">
                <span className="person-name">{h.name}</span>
                <span className="hint-text">
                  {h.releasedAt
                    ? m.released
                    : h.active
                      ? format(m.until, { date: dates.format(new Date(`${h.expiresOn}T00:00:00Z`)) })
                      : m.expired}
                </span>
              </span>
              <span className={`num entry-amount ${h.active ? '' : 'muted'}`}>{fmt(h.amountMinor)}</span>
              {canEdit && h.active && (
                <button type="button" className="btn btn-ghost btn-small" onClick={() => release(h.id)} disabled={busy !== null}>
                  {busy === h.id ? m.releasing : m.release}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form className="stack" onSubmit={add} noValidate>
          {error && (
            <div className="notice notice-error" role="alert">
              {error}
            </div>
          )}
          <div className="field">
            <label htmlFor={ids.name}>{m.name}</label>
            <div className="input-row">
              <input id={ids.name} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder={m.nameHint} autoComplete="off" />
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor={ids.amount}>
                {m.amount} ({currency === 'DOP' ? 'RD$' : currency})
              </label>
              <div className="input-row">
                <input id={ids.amount} inputMode="decimal" className="num" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" autoComplete="off" />
              </div>
            </div>
            <div className="field">
              <label htmlFor={ids.date}>{m.expiresOn}</label>
              <div className="input-row">
                <input id={ids.date} type="date" min={today} value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
              </div>
            </div>
          </div>
          <button type="submit" className="btn btn-ghost" disabled={busy !== null}>
            {busy === 'add' ? m.adding : m.add}
          </button>
        </form>
      )}
    </section>
  );
}
