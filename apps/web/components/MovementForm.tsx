'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount, movementLines, TYPE_ORDER } from '@/lib/ledger';
import { parseAmountToMinor } from '@/lib/money';

type Errors = Partial<Record<'from' | 'to' | 'amount' | 'description' | 'date', string>>;

export function MovementForm({
  spaceId,
  currency,
  accounts,
  today,
  locale,
  m,
  names,
}: {
  spaceId: string;
  currency: string;
  accounts: LedgerAccount[];
  today: string;
  locale: Locale;
  m: Messages['ledger'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { from: useId(), to: useId(), amount: useId(), date: useId(), description: useId() };
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today);
  const [description, setDescription] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // FR-018: one key per movement, kept across retries, so a double tap or a flaky network
  // can never record it twice. A new key is made only after a success.
  const key = useRef<string | null>(null);

  const postable = accounts.filter((a) => !a.isGroup && !a.archived);
  const options = TYPE_ORDER.map((type) => ({
    type,
    accounts: postable.filter((a) => a.type === type),
  })).filter((g) => g.accounts.length > 0);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSaved(null);
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    const next: Errors = {};
    if (!from) next.from = m.errors.from;
    if (!to) next.to = m.errors.to;
    if (from && to && from === to) next.to = m.errors.same;
    if (!amountMinor) next.amount = m.errors.amount;
    if (!description.trim()) next.description = m.errors.description;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) next.date = m.errors.date;
    setErrors(next);
    if (Object.keys(next).length > 0 || !amountMinor) return;

    key.current ??= crypto.randomUUID();
    setSubmitting(true);
    let res: Response | null = null;
    try {
      res = await fetch(`/v1/spaces/${spaceId}/entries`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
        credentials: 'same-origin',
        body: JSON.stringify({ date, description: description.trim(), lines: movementLines(from, to, amountMinor) }),
      });
    } catch {
      res = null;
    }
    setSubmitting(false);

    if (res?.ok) {
      key.current = null;
      setSaved(description.trim());
      setAmount('');
      setDescription('');
      router.refresh();
      return;
    }
    if (res?.status === 401) {
      router.replace('/entrar');
      return;
    }
    setFormError(m.errors.generic);
  }

  const field = (name: keyof Errors) => ({
    'aria-invalid': Boolean(errors[name]),
    'aria-describedby': errors[name] ? `${ids[name]}-error` : undefined,
  });
  const error = (name: keyof Errors) =>
    errors[name] ? (
      <span id={`${ids[name]}-error`} className="error">
        {errors[name]}
      </span>
    ) : null;

  const select = (name: 'from' | 'to', value: string, onChange: (v: string) => void) => (
    <div className="field">
      <label htmlFor={ids[name]}>{name === 'from' ? m.from : m.to}</label>
      <div className="input-row" data-invalid={Boolean(errors[name])}>
        <select id={ids[name]} value={value} onChange={(e) => onChange(e.target.value)} {...field(name)}>
          <option value="">{m.choose}</option>
          {options.map((g) => (
            <optgroup key={g.type} label={m.types[g.type]}>
              {g.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a, names)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
      {error(name)}
    </div>
  );

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="movement-title">
      <h2 id="movement-title">{m.formTitle}</h2>
      <p>{m.formLead}</p>

      <div role="status">{saved && <div className="notice notice-ok">{format(m.saved, { description: saved })}</div>}</div>
      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}

      {select('from', from, setFrom)}
      {select('to', to, setTo)}

      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.amount}>
            {m.amount} ({currency === 'DOP' ? 'RD$' : currency})
          </label>
          <div className="input-row" data-invalid={Boolean(errors.amount)}>
            <input
              id={ids.amount}
              inputMode="decimal"
              autoComplete="off"
              className="num"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={m.amountHint}
              {...field('amount')}
            />
          </div>
          {error('amount')}
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.date}</label>
          <div className="input-row" data-invalid={Boolean(errors.date)}>
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} {...field('date')} />
          </div>
          {error('date')}
        </div>
      </div>

      <div className="field">
        <label htmlFor={ids.description}>{m.description}</label>
        <div className="input-row" data-invalid={Boolean(errors.description)}>
          <input
            id={ids.description}
            maxLength={200}
            autoComplete="off"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={m.descriptionHint}
            {...field('description')}
          />
        </div>
        {error('description')}
      </div>

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
    </form>
  );
}
