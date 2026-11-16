'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount, transferAccounts } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type Errors = Partial<Record<'from' | 'to' | 'amount', string>>;

/** US-014: one action moves money between two of your own accounts; it is never income or spending. */
export function TransferForm({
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
  const t = m.transfer;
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
  const key = useRef<string | null>(null);

  const money = transferAccounts(accounts);
  const label = (a: LedgerAccount) =>
    `${accountName(a, names)} · ${format(t.balance, { amount: formatMinor(a.balanceMinor, currency, locale) })}`;

  if (money.length < 2) {
    return <div className="notice notice-info">{t.noAccounts}</div>;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSaved(null);
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    const next: Errors = {};
    if (!from) next.from = t.errors.from;
    if (!to) next.to = t.errors.to;
    if (from && to && from === to) next.to = t.errors.same;
    if (!amountMinor) next.amount = t.errors.amount;
    setErrors(next);
    if (Object.keys(next).length > 0 || !amountMinor) return;

    key.current ??= crypto.randomUUID();
    setSubmitting(true);
    const res = await fetch(`/v1/spaces/${spaceId}/transfers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        fromAccountId: from,
        toAccountId: to,
        amountMinor,
        date,
        ...(description.trim() ? { description: description.trim() } : {}),
      }),
    }).catch(() => null);
    setSubmitting(false);
    if (res?.ok) {
      key.current = null;
      setSaved(formatMinor(amountMinor, currency, locale));
      setAmount('');
      setDescription('');
      router.refresh();
      return;
    }
    if (res?.status === 401) {
      router.replace('/entrar');
      return;
    }
    setFormError(t.errors.generic);
  }

  const select = (name: 'from' | 'to', value: string, onChange: (v: string) => void) => (
    <div className="field">
      <label htmlFor={ids[name]}>{t[name]}</label>
      <div className="input-row" data-invalid={Boolean(errors[name])}>
        <select id={ids[name]} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={Boolean(errors[name])}>
          <option value="">{m.choose}</option>
          {money.map((a) => (
            <option key={a.id} value={a.id}>
              {label(a)}
            </option>
          ))}
        </select>
      </div>
      {errors[name] && <span className="error">{errors[name]}</span>}
    </div>
  );

  return (
    <form id="transferir" className="card" onSubmit={onSubmit} noValidate aria-labelledby="transfer-title">
      <h2 id="transfer-title">{t.title}</h2>
      <p>{t.lead}</p>
      <div role="status">{saved && <div className="notice notice-ok">{format(t.saved, { amount: saved })}</div>}</div>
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
              aria-invalid={Boolean(errors.amount)}
            />
          </div>
          {errors.amount && <span className="error">{errors.amount}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.description}>{t.description}</label>
        <div className="input-row">
          <input
            id={ids.description}
            maxLength={200}
            autoComplete="off"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t.descriptionHint}
          />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? t.submitting : t.submit}
      </button>
    </form>
  );
}
