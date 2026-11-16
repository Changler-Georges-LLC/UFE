'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, minorToInput, parseAmountToMinor } from '@/lib/money';
import type { FundView } from '@/lib/petty-cash';

type M = Messages['pettyCash'];
type ErrorBody = { error?: { code?: string; details?: { balanceMinor?: string } } } | null;

async function post(url: string, body: unknown, key: string) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  }).catch(() => null);
}

/** US-049: a new petty-cash box — its own cash account, and the float paid into it from cash or the bank. */
export function PettyCashFundForm({
  spaceId,
  sources,
  currency,
  today,
  locale,
  m,
  names,
}: {
  spaceId: string;
  sources: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: M['fundForm'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { name: useId(), float: useId(), from: useId(), date: useId() };
  const [name, setName] = useState(m.nameDefault);
  const [float, setFloat] = useState('');
  const [from, setFrom] = useState(sources.find((a) => a.moneyKind === 'bank')?.id ?? sources[0]?.id ?? '');
  const [date, setDate] = useState(today);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!name.trim()) return setMessage({ ok: false, text: m.errors.name });
    const floatMinor = parseAmountToMinor(float, locale, currency);
    if (!floatMinor) return setMessage({ ok: false, text: m.errors.float });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await post(`/v1/spaces/${spaceId}/petty-cash`, { name: name.trim(), floatMinor, fromAccountId: from, establishedOn: date }, key.current);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setMessage({ ok: true, text: format(m.saved, { name: name.trim(), amount: formatMinor(floatMinor, currency, locale) }) });
      setFloat('');
      return router.refresh();
    }
    setMessage({ ok: false, text: m.errors.generic });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="fund-form-title">
      <h2 id="fund-form-title">{m.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={ids.name}>{m.name}</label>
        <div className="input-row">
          <input id={ids.name} maxLength={80} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.float}>{m.float}</label>
          <div className="input-row">
            <input id={ids.float} inputMode="decimal" className="num" placeholder="0.00" value={float} onChange={(e) => setFloat(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.from}>{m.from}</label>
        <div className="input-row">
          <select id={ids.from} value={from} onChange={(e) => setFrom(e.target.value)}>
            {sources.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? m.submitting : m.submit}
      </button>
    </form>
  );
}

/** US-049 / FR-099: a small expense paid from the box — an entry in the same books, to its category. */
export function PettyCashSpendForm({
  spaceId,
  funds,
  categories,
  currency,
  today,
  locale,
  m,
  names,
}: {
  spaceId: string;
  funds: FundView[];
  categories: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: M['spendForm'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { fund: useId(), amount: useId(), category: useId(), description: useId(), date: useId() };
  const [fund, setFund] = useState(funds[0]?.id ?? '');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState(categories.find((a) => a.templateKey === 'other_expense')?.id ?? categories[0]?.id ?? '');
  const [description, setDescription] = useState('');
  const [date, setDate] = useState(today);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const money = (minor: string) => formatMinor(minor, currency, locale);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    if (!amountMinor) return setMessage({ ok: false, text: m.errors.amount });
    if (!description.trim()) return setMessage({ ok: false, text: m.errors.description });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await post(
      `/v1/spaces/${spaceId}/petty-cash/${fund}/disbursements`,
      { amountMinor, expenseAccountId: category, description: description.trim(), paidOn: date },
      key.current,
    );
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setMessage({ ok: true, text: format(m.saved, { amount: money(amountMinor) }) });
      setAmount('');
      setDescription('');
      return router.refresh();
    }
    const error = ((await res?.json().catch(() => null)) as ErrorBody)?.error;
    if (error?.code === 'petty_cash_short') return setMessage({ ok: false, text: format(m.errors.petty_cash_short, { amount: money(error.details?.balanceMinor ?? '0') }) });
    setMessage({ ok: false, text: m.errors.generic });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="spend-form-title">
      <h2 id="spend-form-title">{m.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      {funds.length > 1 && (
        <div className="field">
          <label htmlFor={ids.fund}>{m.fund}</label>
          <div className="input-row">
            <select id={ids.fund} value={fund} onChange={(e) => setFund(e.target.value)}>
              {funds.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div className="field">
        <label htmlFor={ids.description}>{m.description}</label>
        <div className="input-row">
          <input id={ids.description} maxLength={120} autoComplete="off" placeholder={m.descriptionHint} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.amount}>{m.amount}</label>
          <div className="input-row">
            <input id={ids.amount} inputMode="decimal" className="num" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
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
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? m.submitting : m.submit}
      </button>
    </form>
  );
}

/** US-049: money back into the box — by default what brings it back to its float. */
export function PettyCashTopUp({
  spaceId,
  fund,
  sources,
  currency,
  locale,
  m,
  names,
}: {
  spaceId: string;
  fund: FundView;
  sources: LedgerAccount[];
  currency: string;
  locale: Locale;
  m: M['topUp'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { from: useId(), amount: useId() };
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(sources.find((a) => a.moneyKind === 'cash' && a.id !== fund.accountId)?.id ?? sources[0]?.id ?? '');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const parsed = parseAmountToMinor(amount, locale, currency);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!parsed) return setError(m.errors.amount);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await post(`/v1/spaces/${spaceId}/petty-cash/${fund.id}/top-ups`, { fromAccountId: from, amountMinor: parsed }, key.current);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setOpen(false);
      return router.refresh();
    }
    const code = ((await res?.json().catch(() => null)) as ErrorBody)?.error?.code;
    setError(code === 'petty_cash_full' ? m.errors.petty_cash_full : m.errors.generic);
  }

  if (!open) {
    return (
      <button
        type="button"
        className="btn btn-ghost btn-small"
        onClick={() => {
          // What restores the float now, since spending may have changed since the page first loaded.
          setAmount(fund.toRestoreMinor === '0' ? '' : minorToInput(fund.toRestoreMinor, locale, currency));
          setOpen(true);
        }}
        aria-label={`${m.open}: ${fund.name}`}
      >
        {m.open}
      </button>
    );
  }
  return (
    <form className="settle-form" onSubmit={submit} noValidate>
      <p className="hint-text">{m.lead}</p>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.amount}>{m.amount}</label>
          <div className="input-row">
            <input id={ids.amount} inputMode="decimal" className="num" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.from}>{m.from}</label>
          <div className="input-row">
            <select id={ids.from} value={from} onChange={(e) => setFrom(e.target.value)}>
              {sources
                .filter((a) => a.id !== fund.accountId)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountName(a, names)}
                  </option>
                ))}
            </select>
          </div>
        </div>
      </div>
      <div className="settle-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? m.working : format(m.submit, { amount: parsed ? formatMinor(parsed, currency, locale) : '' })}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
          {m.cancel}
        </button>
      </div>
    </form>
  );
}
