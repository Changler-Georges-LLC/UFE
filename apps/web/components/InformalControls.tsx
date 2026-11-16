'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import type { AgreementDirection, AgreementView } from '@/lib/informal';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';
import { payFromAccounts, spendCategories } from '@/lib/spending';

type M = Messages['informal'];

/** One agreement: what is still owed against what it was, with a payment or a new promise inline. */
export function AgreementRow({
  spaceId,
  agreement,
  accounts,
  currency,
  today,
  locale,
  canEdit,
  m,
  names,
}: {
  spaceId: string;
  agreement: AgreementView;
  accounts: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  canEdit: boolean;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { amount: useId(), account: useId(), date: useId() };
  const money = (minor: string) => formatMinor(minor, currency, locale);
  const dates = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const day = (iso: string) => dates.format(new Date(`${iso}T00:00:00Z`));
  const payers = payFromAccounts(accounts);
  const [mode, setMode] = useState<'settle' | 'promise' | null>(null);
  const [amount, setAmount] = useState('');
  const [account, setAccount] = useState(payers.find((a) => a.moneyKind === 'bank')?.id ?? payers[0]?.id ?? '');
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const a = agreement;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    let path: string;
    let body: Record<string, string>;
    if (mode === 'settle') {
      const amountMinor = amount.trim() ? parseAmountToMinor(amount, locale, currency) : undefined;
      if (amountMinor === null) return setError(m.errors.amount);
      path = `/v1/spaces/${spaceId}/informal/${a.id}/settle`;
      body = { moneyAccountId: account, settledOn: date, ...(amountMinor ? { amountMinor } : {}) };
    } else {
      path = `/v1/spaces/${spaceId}/informal/${a.id}/promise`;
      body = { promisedOn: date };
    }
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(mode === 'settle' ? { 'idempotency-key': key.current } : {}) },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setMode(null);
      setAmount('');
      return router.refresh();
    }
    const err = ((await res?.json().catch(() => null)) as { error?: { code?: string; details?: { owedMinor?: string } } } | null)?.error;
    setError(
      err?.code === 'settlement_exceeds_owed'
        ? format(m.errors.exceeds, { amount: money(err.details?.owedMinor ?? '0') })
        : err?.code === 'promise_before_start'
          ? m.errors.promise
          : err?.code === 'already_settled'
            ? m.errors.settled
            : m.errors.generic,
    );
  }

  const open = (next: 'settle' | 'promise') => {
    setMode(next);
    setError(null);
    setDate(next === 'promise' ? a.promisedOn : today);
  };

  return (
    <li id={`a-${a.id}`} className={`expected-row agreement-row is-${a.state}`}>
      <div className="expected-line">
        <span className="entry-main">
          <span className="person-name">
            {a.counterparty}
            {a.state !== 'open' && <span className={`tag ${a.state === 'overdue' ? 'tag-orange' : ''}`}>{m.states[a.state]}</span>}
          </span>
          <span className="hint-text">
            {a.state !== 'settled' && format(m.promised, { date: day(a.promisedOn) })}
            {a.promiseChanges === 1 && ` ${m.movedOnce}`}
            {a.promiseChanges > 1 && ` ${format(m.moved, { count: String(a.promiseChanges) })}`}
            {a.note && ` · ${a.note}`}
          </span>
        </span>
        <span className="num entry-amount">
          {a.outstandingMinor === a.amountMinor ? money(a.amountMinor) : format(m.of, { outstanding: money(a.outstandingMinor), amount: money(a.amountMinor) })}
        </span>
        {canEdit && a.state !== 'settled' && (
          <span className="expected-actions">
            <button type="button" className="btn btn-ghost btn-small" aria-expanded={mode === 'settle'} aria-label={`${m.settle.open}: ${a.counterparty}`} onClick={() => open('settle')}>
              {m.settle.open}
            </button>
            <button type="button" className="btn btn-ghost btn-small" aria-expanded={mode === 'promise'} aria-label={`${m.promise.open}: ${a.counterparty}`} onClick={() => open('promise')}>
              {m.promise.open}
            </button>
          </span>
        )}
      </div>
      {mode && (
        <form className="settle-form" onSubmit={submit} noValidate>
          {error && (
            <div className="notice notice-error" role="alert">
              {error}
            </div>
          )}
          {mode === 'settle' ? (
            <>
              <div className="field-row">
                <div className="field">
                  <label htmlFor={ids.amount}>
                    {m.settle.amount} ({currency === 'DOP' ? 'RD$' : currency})
                  </label>
                  <div className="input-row">
                    <input
                      id={ids.amount}
                      inputMode="decimal"
                      className="num"
                      autoComplete="off"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      placeholder={money(a.outstandingMinor).replace(/[^\d.,]/g, '')}
                      aria-describedby={`${ids.amount}-help`}
                    />
                  </div>
                  <span id={`${ids.amount}-help`} className="hint-text">
                    {m.settle.amountHelp}
                  </span>
                </div>
                <div className="field">
                  <label htmlFor={ids.date}>{m.settle.date}</label>
                  <div className="input-row">
                    <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                  </div>
                </div>
              </div>
              <div className="field">
                <label htmlFor={ids.account}>{m.settle.account}</label>
                <div className="input-row">
                  <select id={ids.account} value={account} onChange={(e) => setAccount(e.target.value)}>
                    {payers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {accountName(p, names)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </>
          ) : (
            <div className="field">
              <label htmlFor={ids.date}>{m.promise.date}</label>
              <div className="input-row">
                <input id={ids.date} type="date" min={a.startedOn} value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
          )}
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {busy ? m.settle.working : mode === 'settle' ? m.settle.submit : m.promise.submit}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setMode(null)} disabled={busy}>
              {m.settle.cancel}
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

/** US-026: a loan between people — which way it runs, who, how much, until when, and how it began. */
export function AgreementForm({
  spaceId,
  accounts,
  currency,
  today,
  locale,
  m,
  names,
}: {
  spaceId: string;
  accounts: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const f = m.form;
  const ids = { direction: useId(), person: useId(), amount: useId(), started: useId(), promised: useId(), origin: useId(), account: useId(), category: useId(), note: useId() };
  const payers = payFromAccounts(accounts);
  const categories = spendCategories(accounts);
  const [direction, setDirection] = useState<AgreementDirection>('i_owe');
  const [person, setPerson] = useState('');
  const [amount, setAmount] = useState('');
  const [started, setStarted] = useState(today);
  const [promised, setPromised] = useState(today);
  const [origin, setOrigin] = useState<'money' | 'opening' | 'expense'>('money');
  const [account, setAccount] = useState(payers.find((a) => a.moneyKind === 'bank')?.id ?? payers[0]?.id ?? '');
  const [category, setCategory] = useState(categories[0]?.id ?? '');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    if (!person.trim()) return setMessage({ ok: false, text: m.errors.person });
    if (!amountMinor) return setMessage({ ok: false, text: m.errors.amount });
    if (promised < started) return setMessage({ ok: false, text: m.errors.promise });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/informal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        direction,
        counterparty: person.trim(),
        amountMinor,
        startedOn: started,
        promisedOn: promised,
        origin:
          origin === 'money' ? { kind: 'money', accountId: account } : origin === 'expense' ? { kind: 'expense', categoryAccountId: category } : { kind: 'opening' },
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setMessage({ ok: true, text: format(f.saved, { person: person.trim() }) });
      setPerson('');
      setAmount('');
      setNote('');
      return router.refresh();
    }
    key.current = null;
    setMessage({ ok: false, text: m.errors.generic });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="agreement-form-title">
      <h2 id="agreement-form-title">{f.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={ids.direction}>{f.direction}</label>
        <div className="input-row">
          <select
            id={ids.direction}
            value={direction}
            onChange={(e) => {
              const next = e.target.value as AgreementDirection;
              setDirection(next);
              if (next === 'owed_to_me' && origin === 'expense') setOrigin('money');
            }}
          >
            <option value="i_owe">{f.iOwe}</option>
            <option value="owed_to_me">{f.owedToMe}</option>
          </select>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.person}>{f.person}</label>
          <div className="input-row">
            <input id={ids.person} maxLength={120} autoComplete="off" value={person} onChange={(e) => setPerson(e.target.value)} placeholder={f.personHint} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.amount}>
            {f.amount} ({currency === 'DOP' ? 'RD$' : currency})
          </label>
          <div className="input-row">
            <input id={ids.amount} inputMode="decimal" className="num" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
          </div>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.started}>{f.startedOn}</label>
          <div className="input-row">
            <input id={ids.started} type="date" value={started} onChange={(e) => setStarted(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.promised}>{f.promisedOn}</label>
          <div className="input-row">
            <input id={ids.promised} type="date" min={started} value={promised} onChange={(e) => setPromised(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.origin}>{f.origin}</label>
        <div className="input-row">
          <select id={ids.origin} value={origin} onChange={(e) => setOrigin(e.target.value as typeof origin)}>
            <option value="money">{f.originMoney}</option>
            <option value="opening">{f.originOpening}</option>
            {direction === 'i_owe' && <option value="expense">{f.originExpense}</option>}
          </select>
        </div>
      </div>
      {origin === 'money' && (
        <div className="field">
          <label htmlFor={ids.account}>{f.account}</label>
          <div className="input-row">
            <select id={ids.account} value={account} onChange={(e) => setAccount(e.target.value)}>
              {payers.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a, names)}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      {origin === 'expense' && (
        <div className="field">
          <label htmlFor={ids.category}>{f.category}</label>
          <div className="input-row">
            <select id={ids.category} value={category} onChange={(e) => setCategory(e.target.value)}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {accountName(c, names)}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div className="field">
        <label htmlFor={ids.note}>{f.note}</label>
        <div className="input-row">
          <input id={ids.note} maxLength={200} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? f.submitting : f.submit}
      </button>
    </form>
  );
}
