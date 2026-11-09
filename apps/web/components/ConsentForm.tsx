'use client';

import { CONNECTION_MONTHS, type ConnectionScope, DEFAULT_CONNECTION_MONTHS } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { CONSENT_ERRORS, type ConsentNotice, type Provider } from '@/lib/connections';
import { format, type Messages } from '@/lib/i18n';

/**
 * US-104 / FR-229: the person ticks what may be read and for how long; the notice for exactly that
 * request comes back from the API, saying who asks, what is read, how often, what is kept, who sees it
 * and how to stop. Agreeing sends the notice's version: if it changed meanwhile, nothing is connected.
 */
export function ConsentForm({
  spaceId,
  spaceLabel,
  provider,
  locale,
  t,
  roles,
}: {
  spaceId: string;
  spaceLabel: string;
  provider: Provider;
  locale: string;
  t: Messages['connections'];
  roles: Record<string, string>;
}) {
  const id = useId();
  const router = useRouter();
  const [scopes, setScopes] = useState<ConnectionScope[]>([]);
  const [months, setMonths] = useState<number>(DEFAULT_CONNECTION_MONTHS);
  const [notice, setNotice] = useState<ConsentNotice | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = t.consent;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'America/Santo_Domingo' }).format(new Date(iso));

  // A different request is a different notice: it must be read — and agreed to — again.
  useEffect(() => {
    setAccepted(false);
    if (scopes.length === 0) {
      setNotice(null);
      return;
    }
    let live = true;
    const query = new URLSearchParams({ provider: provider.key, scopes: scopes.join(','), months: String(months) });
    fetch(`/v1/spaces/${spaceId}/connections/notice?${query}`, { credentials: 'same-origin' })
      .then((res) => (res.ok ? (res.json() as Promise<{ notice: ConsentNotice }>) : null))
      .then((body) => {
        if (live) setNotice(body?.notice ?? null);
      })
      .catch(() => live && setNotice(null));
    return () => {
      live = false;
    };
  }, [scopes, months, provider.key, spaceId]);

  function toggle(scope: ConnectionScope, on: boolean) {
    setError(null);
    setScopes((all) => (on ? [...all, scope] : all.filter((s) => s !== scope)));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!notice || !accepted) return;
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/connections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ provider: provider.key, scopes: notice.scopes, months: notice.months, noticeVersion: notice.version, accepted: true }),
    }).catch(() => null);
    if (res?.ok) {
      router.push('/conexiones');
      router.refresh();
      return;
    }
    setBusy(false);
    const code = res ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
    const known = CONSENT_ERRORS.find((k) => k === code);
    setError(known ? c.errors[known] : c.errors.generic);
    if (code === 'notice_changed') {
      // Show the notice as it now reads.
      setAccepted(false);
      setScopes((s) => [...s]);
    }
  }

  return (
    <form className="dash-grid" onSubmit={submit}>
      <section className="card" aria-labelledby={`${id}-ask`}>
        <h2 id={`${id}-ask`}>{c.chooseScopes}</h2>
        <p className="hint-text">{c.chooseScopesHint}</p>
        {provider.scopes.map((s) => (
          <div key={s} className="check-field">
            <input id={`${id}-${s}`} type="checkbox" checked={scopes.includes(s)} onChange={(e) => toggle(s, e.target.checked)} />
            <label htmlFor={`${id}-${s}`}>{t.scopes[s].reads}</label>
          </div>
        ))}
        <div className="field">
          <label htmlFor={`${id}-months`}>{c.months}</label>
          <div className="input-row">
            <select id={`${id}-months`} value={months} onChange={(e) => setMonths(Number(e.target.value))}>
              {CONNECTION_MONTHS.map((n) => (
                <option key={n} value={n}>
                  {n === DEFAULT_CONNECTION_MONTHS ? format(c.monthsDefault, { n: String(n) }) : n === 1 ? c.monthsOne : format(c.monthsOption, { n: String(n) })}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {notice && (
        <section className="card wide-card consent-notice" aria-labelledby={`${id}-notice`}>
          <h2 id={`${id}-notice`} className="visually-hidden">
            {format(c.title, { provider: notice.provider.name })}
          </h2>
          <h3>{c.who}</h3>
          <p>{format(c.whoText, { space: spaceLabel, provider: notice.provider.name })}</p>
          {notice.provider.testMode && <p className="hint-text">{c.testModeText}</p>}
          <h3>{c.what}</h3>
          <ul>
            {notice.scopes.map((s) => (
              <li key={s}>{t.scopes[s].reads}</li>
            ))}
          </ul>
          <h3>{c.how}</h3>
          <p>{format(c.daily, { date: day(notice.expiresAt) })}</p>
          <h3>{c.stored}</h3>
          <ul>
            {notice.scopes.map((s) => (
              <li key={s}>{t.scopes[s].stores}</li>
            ))}
          </ul>
          <p className="hint-text">{format(c.storedAfter, { space: spaceLabel, provider: notice.provider.name })}</p>
          <h3>{c.sees}</h3>
          <p className="hint-text">{c.seesLead}</p>
          <ul>
            {notice.viewers.map((v) => (
              <li key={v.email}>
                {v.email} · {roles[v.role] ?? v.role}
              </li>
            ))}
          </ul>
          <h3>{c.stop}</h3>
          <p>{format(c.stopText, { date: day(notice.expiresAt) })}</p>
          <p className="hint-text">{format(c.version, { version: notice.version })}</p>
          <div className="check-field">
            <input id={`${id}-accept`} type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
            <label htmlFor={`${id}-accept`}>{c.accept}</label>
          </div>
          <button type="submit" className="btn btn-primary btn-block" disabled={!accepted || busy}>
            {busy ? c.submitting : c.submit}
          </button>
          {error && (
            <p role="alert" className="notice notice-error">
              {error}
            </p>
          )}
        </section>
      )}
    </form>
  );
}
