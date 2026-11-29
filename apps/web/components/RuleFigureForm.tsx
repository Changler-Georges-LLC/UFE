'use client';

import type { CalculableDomain, Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { parseAmountToMinor } from '@/lib/money';
import { CALCULABLE_DOMAINS } from '@/lib/rules';

type Known = keyof Messages['figures']['form']['errors'];

/** US-103: ask for a figure — it is drawn from the rule set in force on the day, and kept as it came out. */
export function RuleFigureForm({ spaceId, today, locale, m, domains }: { spaceId: string; today: string; locale: Locale; m: Messages['figures']['form']; domains: Messages['figures']['domains'] }) {
  const router = useRouter();
  const ids = { domain: useId(), amount: useId(), amountHelp: useId(), day: useId(), rate: useId() };
  const [domain, setDomain] = useState<CalculableDomain>('isr_salaried');
  const [amount, setAmount] = useState('');
  const [day, setDay] = useState(today);
  const [rate, setRate] = useState<'general' | 'reduced'>('general');
  const [amountError, setAmountError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSaved(false);
    const amountMinor = parseAmountToMinor(amount, locale, 'DOP');
    setAmountError(amountMinor ? null : m.errors.amount);
    if (!amountMinor) return;
    key.current ??= crypto.randomUUID();
    setSubmitting(true);
    const res = await fetch(`/v1/spaces/${spaceId}/rule-figures`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ domain, day, inputs: { amountMinor, ...(domain === 'itbis' ? { rate } : {}) } }),
    }).catch(() => null);
    setSubmitting(false);
    if (res?.ok) {
      key.current = null;
      setSaved(true);
      setAmount('');
      router.refresh();
      return;
    }
    if (res?.status === 401) {
      router.replace('/entrar');
      return;
    }
    key.current = null;
    const code = res ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
    setFormError(code && code in m.errors ? m.errors[code as Known] : m.errors.generic);
  }

  return (
    <form className="card wide-card" onSubmit={onSubmit} noValidate aria-labelledby="figure-form-title">
      <h2 id="figure-form-title">{m.title}</h2>
      <div role="status">{saved && <div className="notice notice-ok">{m.saved}</div>}</div>
      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}
      <div className="field">
        <label htmlFor={ids.domain}>{m.domain}</label>
        <div className="input-row">
          <select id={ids.domain} value={domain} onChange={(e) => setDomain(e.target.value as CalculableDomain)}>
            {[...CALCULABLE_DOMAINS].reverse().map((d) => (
              <option key={d} value={d}>
                {domains[d]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.amount}>{m.amount} (RD$)</label>
          <div className="input-row" data-invalid={Boolean(amountError)}>
            <input
              id={ids.amount}
              inputMode="decimal"
              autoComplete="off"
              className="num"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              aria-invalid={Boolean(amountError)}
              aria-describedby={ids.amountHelp}
            />
          </div>
          <span id={ids.amountHelp} className="hint-text">
            {m.amountHelp[domain]}
          </span>
          {amountError && <span className="error">{amountError}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.day}>{m.day}</label>
          <div className="input-row">
            <input id={ids.day} type="date" value={day} onChange={(e) => setDay(e.target.value)} />
          </div>
        </div>
      </div>
      {domain === 'itbis' && (
        <div className="field">
          <label htmlFor={ids.rate}>{m.rate}</label>
          <div className="input-row">
            <select id={ids.rate} value={rate} onChange={(e) => setRate(e.target.value as 'general' | 'reduced')}>
              <option value="general">{m.rates.general}</option>
              <option value="reduced">{m.rates.reduced}</option>
            </select>
          </div>
        </div>
      )}
      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {m.submit}
      </button>
    </form>
  );
}
