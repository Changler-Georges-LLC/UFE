'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import type { MemberBalance } from '@/lib/household';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type M = Messages['household'];

function errorText(code: string | undefined, m: M, details?: { owedMinor?: string }, money?: (minor: string) => string): string {
  switch (code) {
    case 'exceeds_owed':
      return format(m.errors.exceeds, { amount: money?.(details?.owedMinor ?? '0') ?? '' });
    case 'nothing_owed':
      return m.errors.nothingOwed;
    case 'account_not_shared':
      return m.errors.notShared;
    case 'date_in_future':
      return m.errors.future;
    default:
      return m.errors.generic;
  }
}

/** US-035: "I paid a household bill myself" — the household's expense, and a debt to me. */
export function AdvanceForm({
  spaceId,
  categories,
  currency,
  today,
  locale,
  m,
  names,
}: {
  spaceId: string;
  categories: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const f = m.form;
  const ids = { description: useId(), amount: useId(), category: useId(), date: useId() };
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState(categories.find((c) => c.templateKey === 'utilities')?.id ?? categories[0]?.id ?? '');
  const [date, setDate] = useState(today);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    if (!description.trim()) return setMessage({ ok: false, text: m.errors.description });
    if (!amountMinor) return setMessage({ ok: false, text: m.errors.amount });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/member-advances`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ categoryAccountId: category, amountMinor, description: description.trim(), paidOn: date }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setMessage({ ok: true, text: format(f.saved, { amount: formatMinor(amountMinor, currency, locale) }) });
      setDescription('');
      setAmount('');
      return router.refresh();
    }
    const err = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error;
    setMessage({ ok: false, text: errorText(err?.code, m) });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="advance-form-title">
      <h2 id="advance-form-title">{f.title}</h2>
      <p className="hint-text">{f.lead}</p>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={ids.description}>{f.description}</label>
        <div className="input-row">
          <input id={ids.description} maxLength={120} autoComplete="off" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={f.descriptionHint} />
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.amount}>
            {f.amount} ({currency === 'DOP' ? 'RD$' : currency})
          </label>
          <div className="input-row">
            <input id={ids.amount} inputMode="decimal" className="num" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{f.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>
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
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? f.submitting : f.submit}
      </button>
    </form>
  );
}

/** US-035: one member — what the household owes them, how it came about, and paying it back. */
export function MemberOwed({
  spaceId,
  member,
  isMe,
  accounts,
  from,
  currency,
  today,
  locale,
  canPay,
  m,
  names,
}: {
  spaceId: string;
  member: MemberBalance;
  isMe: boolean;
  accounts: LedgerAccount[];
  /** Household-wide money the payment may come from. */
  from: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  canPay: boolean;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { amount: useId(), from: useId(), date: useId() };
  const money = (minor: string) => formatMinor(minor, currency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const nameOf = (id: string) => {
    const a = accounts.find((x) => x.id === id);
    return a ? accountName(a, names) : '—';
  };
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [account, setAccount] = useState(from[0]?.id ?? '');
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const owed = member.owedMinor !== '0';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const amountMinor = amount.trim() ? parseAmountToMinor(amount, locale, currency) : undefined;
    if (amountMinor === null) return setError(m.errors.amount);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/member-advances/${member.userId}/reimburse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ fromAccountId: account, settledOn: date, ...(amountMinor ? { amountMinor } : {}) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setOpen(false);
      setAmount('');
      return router.refresh();
    }
    const err = ((await res?.json().catch(() => null)) as { error?: { code?: string; details?: { owedMinor?: string } } } | null)?.error;
    key.current = null;
    setError(errorText(err?.code, m, err?.details, money));
  }

  const history = [
    ...member.advances.map((a) => ({ key: a.id, on: a.paidOn, text: `${a.description} · ${nameOf(a.categoryAccountId)}`, amount: money(a.amountMinor), kind: 'advance' as const })),
    ...member.reimbursements.map((r) => ({ key: r.id, on: r.settledOn, text: format(m.reimbursedFrom, { account: nameOf(r.fromAccountId) }), amount: `−${money(r.amountMinor)}`, kind: 'paid' as const })),
  ].sort((a, b) => a.on.localeCompare(b.on));

  return (
    <section className="card wide-card" aria-labelledby={`owed-${member.userId}`}>
      <div className="card-head">
        <h2 id={`owed-${member.userId}`}>{isMe ? m.toYou : format(m.toMember, { email: member.email })}</h2>
        <span className="goal-tags">
          {member.former && <span className="tag">{m.shares.former}</span>}
          <span className={`tag ${owed ? 'tag-orange' : ''}`}>{owed ? m.open : m.settled}</span>
        </span>
      </div>
      <p className="net-worth-figure num">{money(member.owedMinor)}</p>
      <p className="hint-text">{m.owedHelp}</p>
      {canPay && owed && !open && (
        <div className="expected-actions">
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)} disabled={from.length === 0}>
            {m.pay.open}
          </button>
          {from.length === 0 && <span className="hint-text">{m.pay.noShared}</span>}
        </div>
      )}
      {open && (
        <form className="settle-form" onSubmit={submit} noValidate>
          {error && (
            <div className="notice notice-error" role="alert">
              {error}
            </div>
          )}
          <div className="field-row">
            <div className="field">
              <label htmlFor={ids.amount}>
                {m.pay.amount} ({currency === 'DOP' ? 'RD$' : currency})
              </label>
              <div className="input-row">
                <input
                  id={ids.amount}
                  inputMode="decimal"
                  className="num"
                  autoComplete="off"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder={money(member.owedMinor).replace(/[^\d.,]/g, '')}
                  aria-describedby={`${ids.amount}-help`}
                />
              </div>
              <span id={`${ids.amount}-help`} className="hint-text">
                {m.pay.amountHelp}
              </span>
            </div>
            <div className="field">
              <label htmlFor={ids.date}>{m.pay.date}</label>
              <div className="input-row">
                <input id={ids.date} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
          </div>
          <div className="field">
            <label htmlFor={ids.from}>{m.pay.from}</label>
            <div className="input-row">
              <select id={ids.from} value={account} onChange={(e) => setAccount(e.target.value)}>
                {from.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountName(a, names)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {busy ? m.pay.working : m.pay.submit}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
              {m.pay.cancel}
            </button>
          </div>
        </form>
      )}
      {history.length > 0 && (
        <ul className="entries">
          {history.map((h) => (
            <li key={h.key} className="entry-row">
              <span className="entry-main">
                <span className="person-name">{day(h.on)}</span>
                <span className="hint-text">{h.text}</span>
              </span>
              <span className={`num entry-amount ${h.kind === 'paid' ? 'is-paid' : ''}`}>{h.amount}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
