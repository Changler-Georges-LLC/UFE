'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { INCOME_CADENCES, type IncomeCadence, incomeCategories } from '@/lib/income';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type Errors = Partial<Record<'source' | 'amount' | 'day', string>>;

/** US-019: note money you expect — once, or on a schedule (FR-041). It never counts as available. */
export function ExpectedForm({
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
  m: Messages['income']['expected']['form'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = {
    once: useId(),
    repeating: useId(),
    source: useId(),
    amount: useId(),
    date: useId(),
    cadence: useId(),
    day: useId(),
    category: useId(),
  };
  const categories = incomeCategories(accounts);
  const [repeating, setRepeating] = useState(false);
  const [source, setSource] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today);
  const [cadence, setCadence] = useState<IncomeCadence>('monthly');
  const [dayOfMonth, setDayOfMonth] = useState(today.slice(8, 10).replace(/^0/, ''));
  const [category, setCategory] = useState(categories.find((a) => a.templateKey === 'freelance_income')?.id ?? categories[0]?.id ?? '');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSaved(null);
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    const dayNumber = Number(dayOfMonth);
    const next: Errors = {};
    if (!source.trim()) next.source = m.errors.source;
    if (!amountMinor) next.amount = m.errors.amount;
    if (repeating && cadence === 'monthly' && !(Number.isInteger(dayNumber) && dayNumber >= 1 && dayNumber <= 31)) next.day = m.errors.day;
    setErrors(next);
    if (Object.keys(next).length > 0 || !amountMinor) return;

    const common = { source: source.trim(), amountMinor, ...(category ? { categoryAccountId: category } : {}) };
    const [path, body] = repeating
      ? ['income-rules', { ...common, cadence, startsOn: date, ...(cadence === 'monthly' ? { dayOfMonth: dayNumber } : {}) }]
      : ['expected-income', { ...common, dueOn: date }];
    key.current ??= crypto.randomUUID();
    setSubmitting(true);
    const res = await fetch(`/v1/spaces/${spaceId}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).catch(() => null);
    setSubmitting(false);
    if (res?.ok) {
      key.current = null;
      setSaved(format(m.saved, { amount: formatMinor(amountMinor, currency, locale), source: source.trim() }));
      setSource('');
      setAmount('');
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
    <form className="card wide-card" onSubmit={onSubmit} noValidate aria-labelledby="expected-form-title">
      <h2 id="expected-form-title">{m.title}</h2>
      <p>{m.lead}</p>
      <div role="status">{saved && <div className="notice notice-ok">{saved}</div>}</div>
      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}

      <fieldset className="segmented">
        <legend className="visually-hidden">{m.title}</legend>
        <input id={ids.once} type="radio" name="repeats" checked={!repeating} onChange={() => setRepeating(false)} />
        <label htmlFor={ids.once}>{m.once}</label>
        <input id={ids.repeating} type="radio" name="repeats" checked={repeating} onChange={() => setRepeating(true)} />
        <label htmlFor={ids.repeating}>{m.repeating}</label>
      </fieldset>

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
      </div>

      <div className="field-row">
        {repeating && (
          <div className="field">
            <label htmlFor={ids.cadence}>{m.cadence}</label>
            <div className="input-row">
              <select id={ids.cadence} value={cadence} onChange={(e) => setCadence(e.target.value as IncomeCadence)}>
                {INCOME_CADENCES.map((c) => (
                  <option key={c} value={c}>
                    {m.cadences[c]}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        {repeating && cadence === 'monthly' && (
          <div className="field">
            <label htmlFor={ids.day}>{m.dayOfMonth}</label>
            <div className="input-row" data-invalid={Boolean(errors.day)}>
              <input
                id={ids.day}
                inputMode="numeric"
                className="num"
                value={dayOfMonth}
                onChange={(e) => setDayOfMonth(e.target.value)}
                aria-invalid={Boolean(errors.day)}
              />
            </div>
            {errors.day && <span className="error">{errors.day}</span>}
          </div>
        )}
        <div className="field">
          <label htmlFor={ids.date}>{repeating ? m.startsOn : m.dueOn}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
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

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
    </form>
  );
}
