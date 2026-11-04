'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { depositAccounts, incomeCategories } from '@/lib/income';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type Errors = Partial<Record<'source' | 'amount' | 'deposit', string>>;

/** US-018: income from any source; a one-off is saved as received but kept out of comparisons (FR-048). */
export function IncomeForm({
  spaceId,
  currency,
  accounts,
  today,
  locale,
  m,
  payslipM,
  names,
}: {
  spaceId: string;
  currency: string;
  accounts: LedgerAccount[];
  today: string;
  locale: Locale;
  m: Messages['income']['other'];
  payslipM: Messages['income']['payslip'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { source: useId(), date: useId(), amount: useId(), deposit: useId(), category: useId(), oneOff: useId(), note: useId() };
  const deposits = depositAccounts(accounts);
  const categories = incomeCategories(accounts);
  const [source, setSource] = useState('');
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState('');
  const [deposit, setDeposit] = useState(deposits.find((a) => a.moneyKind === 'bank')?.id ?? '');
  const [category, setCategory] = useState(categories.find((a) => a.templateKey === 'freelance_income')?.id ?? categories[0]?.id ?? '');
  const [oneOff, setOneOff] = useState(false);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const key = useRef<string | null>(null);

  if (deposits.length === 0) {
    return <div className="notice notice-info">{payslipM.noAccounts}</div>;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSaved(null);
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    const next: Errors = {};
    if (!source.trim()) next.source = m.errors.source;
    if (!amountMinor) next.amount = m.errors.amount;
    if (!deposit) next.deposit = m.errors.deposit;
    setErrors(next);
    if (Object.keys(next).length > 0 || !amountMinor) return;

    key.current ??= crypto.randomUUID();
    setSubmitting(true);
    const res = await fetch(`/v1/spaces/${spaceId}/income`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        source: source.trim(),
        receivedOn: date,
        amountMinor,
        depositAccountId: deposit,
        ...(category ? { categoryAccountId: category } : {}),
        ...(oneOff ? { nonRecurring: true } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    }).catch(() => null);
    setSubmitting(false);
    if (res?.ok) {
      key.current = null;
      setSaved(format(m.saved, { amount: formatMinor(amountMinor, currency, locale), source: source.trim() }));
      setAmount('');
      setNote('');
      setOneOff(false);
      router.refresh();
      return;
    }
    if (res?.status === 401) {
      router.replace('/entrar');
      return;
    }
    setFormError(m.errors.generic);
  }

  return (
    <form className="card wide-card" onSubmit={onSubmit} noValidate aria-labelledby="income-title">
      <h2 id="income-title">{m.title}</h2>
      <p>{m.lead}</p>
      <div role="status">{saved && <div className="notice notice-ok">{saved}</div>}</div>
      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}

      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.source}>{m.source}</label>
          <div className="input-row" data-invalid={Boolean(errors.source)}>
            <input
              id={ids.source}
              maxLength={120}
              autoComplete="off"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              placeholder={m.sourceHint}
              aria-invalid={Boolean(errors.source)}
            />
          </div>
          {errors.source && <span className="error">{errors.source}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.receivedOn}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>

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
              placeholder="0.00"
              aria-invalid={Boolean(errors.amount)}
            />
          </div>
          {errors.amount && <span className="error">{errors.amount}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.deposit}>{m.deposit}</label>
          <div className="input-row" data-invalid={Boolean(errors.deposit)}>
            <select id={ids.deposit} value={deposit} onChange={(e) => setDeposit(e.target.value)}>
              <option value="">{m.choose}</option>
              {deposits.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a, names)}
                </option>
              ))}
            </select>
          </div>
          {errors.deposit && <span className="error">{errors.deposit}</span>}
        </div>
      </div>

      <div className="field">
        <label htmlFor={ids.category}>{m.category}</label>
        <div className="input-row">
          <select id={ids.category} value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="check-field">
        <input id={ids.oneOff} type="checkbox" checked={oneOff} onChange={(e) => setOneOff(e.target.checked)} aria-describedby={`${ids.oneOff}-help`} />
        <label htmlFor={ids.oneOff}>{m.oneOff}</label>
        <p id={`${ids.oneOff}-help`} className="hint-text">
          {m.oneOffHelp}
        </p>
      </div>

      <div className="field">
        <label htmlFor={ids.note}>{m.note}</label>
        <div className="input-row">
          <input id={ids.note} maxLength={200} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} placeholder={m.noteHint} />
        </div>
      </div>

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
    </form>
  );
}
