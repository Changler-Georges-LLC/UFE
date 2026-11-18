'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { parseAmountToMinor } from '@/lib/money';
import type { TaxClaimState } from '@/lib/tax-profile';

type M = Messages['taxClaims'];

async function failure(res: Response | null, m: M): Promise<string> {
  const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
  return (code && m.errors[code as keyof M['errors']]) || m.errors.generic;
}

/** E18 / US-092: start tracking a balance-in-favour claim; it begins as "preparing". */
export function OpenClaim({ spaceId, today, defaultPeriod, locale, m }: { spaceId: string; today: string; defaultPeriod: string; locale: Locale; m: M }) {
  const router = useRouter();
  const ids = { period: useId(), amount: useId(), started: useId(), note: useId() };
  const [period, setPeriod] = useState(defaultPeriod);
  const [amount, setAmount] = useState('');
  const [started, setStarted] = useState(today);
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const amountMinor = parseAmountToMinor(amount, locale, 'DOP');
    if (!amountMinor || amountMinor === '0') return setMessage({ ok: false, text: m.errors.amount });
    setBusy(true);
    key.current ??= crypto.randomUUID();
    const res = await fetch(`/v1/spaces/${spaceId}/tax-claims`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ obligation: 'it1', period, amountMinor, startedOn: started, ...(note.trim() ? { note: note.trim() } : {}) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setAmount('');
      setNote('');
      setMessage({ ok: true, text: m.open.saved });
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    key.current = null;
    setMessage({ ok: false, text: await failure(res, m) });
  }

  return (
    <form className="card stack" noValidate onSubmit={onSubmit} aria-label={m.open.title}>
      <h2>{m.open.title}</h2>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.period}>{m.open.period}</label>
          <div className="input-row">
            <input id={ids.period} type="month" value={period} max={today.slice(0, 7)} onChange={(e) => setPeriod(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.amount}>{m.open.amount}</label>
          <div className="input-row">
            <input id={ids.amount} inputMode="decimal" className="num" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.started}>{m.open.startedOn}</label>
        <div className="input-row">
          <input id={ids.started} type="date" value={started} max={today} onChange={(e) => setStarted(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.note}>{m.open.note}</label>
        <div className="input-row">
          <input id={ids.note} maxLength={500} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      {message && (
        <p className={`notice ${message.ok ? 'notice-success' : 'notice-error'}`} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.open.saving : m.open.save}
      </button>
    </form>
  );
}

/** FR-193, FR-196: report the next state — a rejection asks for the reason given — or attach a document. */
export function ClaimActions({ spaceId, claimId, next, today, m }: { spaceId: string; claimId: string; next: TaxClaimState[]; today: string; m: M }) {
  const router = useRouter();
  const ids = { state: useId(), date: useId(), note: useId(), reason: useId(), route: useId(), file: useId(), fileDate: useId(), fileNote: useId() };
  const [state, setState] = useState<TaxClaimState>(next[0]!);
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [route, setRoute] = useState('');
  const [fileDate, setFileDate] = useState(today);
  const [fileNote, setFileNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (state === 'rejected' && !reason.trim()) return setError(m.errors.reason_required);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/tax-claims/${claimId}/states`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        state,
        reportedOn: date,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(state === 'rejected' ? { reason: reason.trim(), ...(route.trim() ? { disputeRoute: route.trim() } : {}) } : {}),
      }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) return router.refresh();
    if (res?.status === 401) return router.replace('/entrar');
    setError(await failure(res, m));
  }

  async function upload(file: File) {
    setError(null);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/tax-claims/${claimId}/documents`, {
      method: 'POST',
      headers: { 'content-type': file.type, 'x-filename': encodeURIComponent(file.name), 'x-reported-on': fileDate, ...(fileNote.trim() ? { 'x-note': encodeURIComponent(fileNote.trim()) } : {}) },
      credentials: 'same-origin',
      body: file,
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setFileNote('');
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    setError(await failure(res, m));
  }

  if (next.length === 0) return <p className="hint-text">{m.report.finished}</p>;
  return (
    <div className="stack">
      <form className="stack edit-record" noValidate onSubmit={onSubmit} aria-label={m.report.title}>
        <p className="person-name">{m.report.title}</p>
        <div className="field-row">
          <div className="field">
            <label htmlFor={ids.state}>{m.report.state}</label>
            <div className="input-row">
              <select id={ids.state} value={state} onChange={(e) => setState(e.target.value as TaxClaimState)}>
                {next.map((s) => (
                  <option key={s} value={s}>
                    {m.states[s]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor={ids.date}>{m.report.reportedOn}</label>
            <div className="input-row">
              <input id={ids.date} type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
        </div>
        {state === 'rejected' && (
          <>
            <div className="field">
              <label htmlFor={ids.reason}>{m.report.reason}</label>
              <div className="input-row">
                <input id={ids.reason} maxLength={500} autoComplete="off" value={reason} onChange={(e) => setReason(e.target.value)} required />
              </div>
            </div>
            <div className="field">
              <label htmlFor={ids.route}>{m.report.route}</label>
              <div className="input-row">
                <input id={ids.route} maxLength={300} autoComplete="off" value={route} onChange={(e) => setRoute(e.target.value)} />
              </div>
            </div>
          </>
        )}
        <div className="field">
          <label htmlFor={ids.note}>{m.report.note}</label>
          <div className="input-row">
            <input id={ids.note} maxLength={500} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? m.report.saving : m.report.save}
        </button>
      </form>
      <div className="stack">
        <div className="field-row">
          <div className="field">
            <label htmlFor={ids.fileDate}>{m.attach.reportedOn}</label>
            <div className="input-row">
              <input id={ids.fileDate} type="date" value={fileDate} max={today} onChange={(e) => setFileDate(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={ids.fileNote}>{m.attach.note}</label>
            <div className="input-row">
              <input id={ids.fileNote} maxLength={500} autoComplete="off" value={fileNote} onChange={(e) => setFileNote(e.target.value)} />
            </div>
          </div>
        </div>
        <label className="btn btn-ghost btn-small" htmlFor={ids.file}>
          {busy ? m.attach.saving : m.attach.label}
        </label>
        <input
          id={ids.file}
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
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
