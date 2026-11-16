'use client';

import { DENOMINATIONS, denominationTotal, type Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { CASH_COUNT_REASONS, type CashCountReason } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

/**
 * US-051: count the till, bill by bill or as a total. The difference from what the books expect shows
 * as you count, and a difference needs a reason before it is saved — the API checks both again.
 */
export function TillCountForm({
  spaceId,
  accountId,
  date,
  expectedMinor,
  currency,
  locale,
  m,
  reasons,
}: {
  spaceId: string;
  accountId: string;
  date: string;
  expectedMinor: string;
  currency: string;
  locale: Locale;
  m: Messages['till']['form'];
  reasons: Messages['cashCount']['reasons'];
}) {
  const router = useRouter();
  const ids = { mode: useId(), total: useId(), reason: useId(), note: useId(), denom: useId() };
  const known = DENOMINATIONS[currency] ?? [];
  const [mode, setMode] = useState<'denominations' | 'total'>(known.length > 0 ? 'denominations' : 'total');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [total, setTotal] = useState('');
  const [reason, setReason] = useState<CashCountReason | ''>('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const money = (minor: bigint | string) => formatMinor(minor.toString(), currency, locale);

  const pieces = Object.fromEntries(Object.entries(counts).filter(([, v]) => v.trim() !== '').map(([k, v]) => [k, Number(v)]));
  const piecesValid = Object.values(pieces).every((n) => Number.isInteger(n) && n >= 0);
  const counted: bigint | null =
    mode === 'denominations'
      ? piecesValid && Object.keys(pieces).length > 0
        ? denominationTotal(currency, pieces)
        : null
      : total.trim() === ''
        ? null
        : /^0+([.,]0*)?$/.test(total.trim())
          ? 0n
          : (() => {
              const minor = parseAmountToMinor(total, locale, currency);
              return minor === null ? null : BigInt(minor);
            })();
  const variance = counted === null ? null : counted - BigInt(expectedMinor);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (counted === null) return setMessage({ ok: false, text: m.errors.counted });
    if (variance !== 0n && !reason) return setMessage({ ok: false, text: m.errors.reason });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/cash-counts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        accountId,
        date,
        countedMinor: counted.toString(),
        ...(mode === 'denominations' ? { denominations: pieces } : {}),
        ...(variance !== 0n && reason ? { reason } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setMessage({ ok: true, text: m.saved });
      setCounts({});
      setTotal('');
      setReason('');
      setNote('');
      return router.refresh();
    }
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setMessage({ ok: false, text: code === 'denominations_mismatch' ? m.errors.denominations_mismatch : code === 'reason_required' ? m.errors.reason : m.errors.generic });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="till-form-title">
      <h2 id="till-form-title">{m.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      {known.length > 0 && (
        <fieldset className="segmented">
          <legend className="visually-hidden">{m.title}</legend>
          {(['denominations', 'total'] as const).map((k) => (
            <span key={k}>
              <input id={`${ids.mode}-${k}`} type="radio" name={ids.mode} checked={mode === k} onChange={() => setMode(k)} />
              <label htmlFor={`${ids.mode}-${k}`}>{k === 'denominations' ? m.byDenomination : m.byTotal}</label>
            </span>
          ))}
        </fieldset>
      )}
      {mode === 'denominations' ? (
        <div className="till-denominations">
          {known.map((value) => (
            <div key={value} className="field">
              <label htmlFor={`${ids.denom}-${value}`}>{money(String(value))}</label>
              <div className="input-row">
                <input
                  id={`${ids.denom}-${value}`}
                  inputMode="numeric"
                  className="num"
                  placeholder="0"
                  value={counts[value] ?? ''}
                  onChange={(e) => setCounts({ ...counts, [value]: e.target.value.replace(/\D/g, '') })}
                />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="field">
          <label htmlFor={ids.total}>{m.total}</label>
          <div className="input-row">
            <input id={ids.total} inputMode="decimal" className="num" placeholder="0.00" value={total} onChange={(e) => setTotal(e.target.value)} />
          </div>
        </div>
      )}
      <dl className="income-compare sales-split">
        <div>
          <dt>{m.expected}</dt>
          <dd className="num">{money(expectedMinor)}</dd>
        </div>
        <div>
          <dt>{m.counted}</dt>
          <dd className="num">{counted === null ? '—' : money(counted)}</dd>
        </div>
        <div>
          <dt>{m.difference}</dt>
          <dd className={`num ${variance !== null && variance < 0n ? 'budget-over' : ''}`}>{variance === null ? '—' : money(variance)}</dd>
        </div>
      </dl>
      {variance !== null && variance !== 0n && (
        <div className="field">
          <label htmlFor={ids.reason}>{m.reason}</label>
          <div className="input-row">
            <select id={ids.reason} value={reason} onChange={(e) => setReason(e.target.value as CashCountReason)}>
              <option value="">{m.reasonNone}</option>
              {CASH_COUNT_REASONS.map((r) => (
                <option key={r} value={r}>
                  {reasons[r]}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div className="field">
        <label htmlFor={ids.note}>{m.note}</label>
        <div className="input-row">
          <input id={ids.note} maxLength={300} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? m.submitting : m.submit}
      </button>
    </form>
  );
}
