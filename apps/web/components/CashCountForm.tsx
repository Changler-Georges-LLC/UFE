'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { CASH_COUNT_REASONS, type CashCountReason, cashVariance } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

/**
 * US-015: say what you counted. The difference from the ledger shows as you type, and a difference
 * needs a reason before it can be saved; the server checks both again.
 */
export function CashCountForm({
  spaceId,
  accountId,
  currency,
  expectedMinor,
  locale,
  m,
}: {
  spaceId: string;
  accountId: string;
  currency: string;
  expectedMinor: string;
  locale: Locale;
  m: Messages['cashCount'];
}) {
  const router = useRouter();
  const ids = { counted: useId(), reason: useId(), note: useId() };
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState<CashCountReason | ''>('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ counted?: string; reason?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const key = useRef<string | null>(null);

  const money = (minor: string) => formatMinor(minor, currency, locale);
  // An empty field or a plain "0" both mean zero cash; parseAmountToMinor refuses zero on purpose.
  const countedMinor = counted.trim() === '' ? null : /^0+([.,]0*)?$/.test(counted.trim()) ? '0' : parseAmountToMinor(counted, locale, currency);
  const variance = cashVariance(expectedMinor, countedMinor);
  const differs = variance !== null && variance !== '0';
  const abs = variance?.replace('-', '') ?? '0';

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSaved(false);
    const next: typeof errors = {};
    if (countedMinor === null) next.counted = m.errors.counted;
    if (differs && !reason) next.reason = m.errors.reason;
    setErrors(next);
    if (Object.keys(next).length > 0 || countedMinor === null) return;

    key.current ??= crypto.randomUUID();
    setSubmitting(true);
    const res = await fetch(`/v1/spaces/${spaceId}/cash-counts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        accountId,
        countedMinor,
        ...(differs && reason ? { reason } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    }).catch(() => null);
    setSubmitting(false);
    if (res?.ok) {
      key.current = null;
      setSaved(true);
      setCounted('');
      setReason('');
      setNote('');
      router.refresh();
      return;
    }
    setFormError(m.errors.generic);
  }

  return (
    <form className="card wide-card" onSubmit={onSubmit} noValidate aria-labelledby="count-title">
      <h2 id="count-title">{m.title}</h2>
      <p>{m.lead}</p>
      <div role="status">{saved && <div className="notice notice-ok">{m.saved}</div>}</div>
      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}

      <div className="field">
        <label htmlFor={ids.counted}>
          {m.counted} ({currency === 'DOP' ? 'RD$' : currency})
        </label>
        <div className="input-row" data-invalid={Boolean(errors.counted)}>
          <input
            id={ids.counted}
            inputMode="decimal"
            autoComplete="off"
            className="num"
            value={counted}
            onChange={(e) => {
              setCounted(e.target.value);
              key.current = null;
            }}
            placeholder="0.00"
            aria-invalid={Boolean(errors.counted)}
          />
        </div>
        {errors.counted && <span className="error">{errors.counted}</span>}
      </div>

      <div className={`balance-check ${variance === null ? '' : differs ? 'is-off' : 'is-balanced'}`} aria-live="polite">
        <dl>
          <div>
            <dt>{m.expected}</dt>
            <dd className="num">{money(expectedMinor)}</dd>
          </div>
          <div>
            <dt>{m.counted}</dt>
            <dd className="num">{countedMinor === null ? '—' : money(countedMinor)}</dd>
          </div>
          <div>
            <dt>{m.difference}</dt>
            <dd className="num">{variance === null ? '—' : money(variance)}</dd>
          </div>
        </dl>
        {variance !== null && (
          <p>{!differs ? m.match : variance.startsWith('-') ? format(m.short, { amount: money(abs) }) : format(m.over, { amount: money(abs) })}</p>
        )}
      </div>

      {differs && (
        <div className="field">
          <label htmlFor={ids.reason}>{m.reason}</label>
          <div className="input-row" data-invalid={Boolean(errors.reason)}>
            <select id={ids.reason} value={reason} onChange={(e) => setReason(e.target.value as CashCountReason)} aria-invalid={Boolean(errors.reason)}>
              <option value="">—</option>
              {CASH_COUNT_REASONS.map((r) => (
                <option key={r} value={r}>
                  {m.reasons[r]}
                </option>
              ))}
            </select>
          </div>
          {errors.reason && <span className="error">{errors.reason}</span>}
        </div>
      )}

      <div className="field">
        <label htmlFor={ids.note}>{m.note}</label>
        <div className="input-row">
          <input id={ids.note} maxLength={300} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
    </form>
  );
}
