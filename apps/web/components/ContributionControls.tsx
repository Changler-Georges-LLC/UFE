'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type M = Messages['household']['contributions'];

/**
 * US-036: money a member puts into the household — from outside its books, or from one of their own
 * shared accounts. A transfer, never the household's income.
 */
export function ContributionForm({
  spaceId,
  me,
  members,
  into,
  ownShared,
  currency,
  today,
  locale,
  m,
  names,
}: {
  spaceId: string;
  me: { userId: string; email: string };
  /** The other members of the household. */
  members: { userId: string; email: string }[];
  /** Household-wide money it may go into. */
  into: LedgerAccount[];
  /** The asker's own household-wide accounts it may come from. */
  ownShared: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const f = m.form;
  const ids = { member: useId(), to: useId(), from: useId(), amount: useId(), date: useId(), note: useId() };
  const [member, setMember] = useState(me.userId);
  const [to, setTo] = useState(into.find((a) => a.moneyKind === 'bank')?.id ?? into[0]?.id ?? '');
  const [from, setFrom] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const forMe = member === me.userId;
  const sources = ownShared.filter((a) => a.id !== to);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    if (!amountMinor) return setMessage({ ok: false, text: f.errors.amount });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/contributions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        memberUserId: member,
        toAccountId: to,
        ...(forMe && from ? { fromAccountId: from } : {}),
        amountMinor,
        contributedOn: date,
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      const who = forMe ? me.email : (members.find((x) => x.userId === member)?.email ?? '');
      setMessage({ ok: true, text: format(f.saved, { amount: formatMinor(amountMinor, currency, locale), who }) });
      setAmount('');
      setNote('');
      return router.refresh();
    }
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setMessage({ ok: false, text: code === 'account_not_shared' ? f.errors.notShared : code === 'date_in_future' ? f.errors.future : f.errors.generic });
  }

  if (into.length === 0) {
    return (
      <section className="card">
        <h2>{f.title}</h2>
        <p className="hint-text">{f.noShared}</p>
      </section>
    );
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="contribution-form-title">
      <h2 id="contribution-form-title">{f.title}</h2>
      <p className="hint-text">{f.lead}</p>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={ids.member}>{f.member}</label>
        <div className="input-row">
          <select id={ids.member} value={member} onChange={(e) => setMember(e.target.value)}>
            <option value={me.userId}>{format(f.me, { email: me.email })}</option>
            {members.map((x) => (
              <option key={x.userId} value={x.userId}>
                {x.email}
              </option>
            ))}
          </select>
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
        <label htmlFor={ids.to}>{f.to}</label>
        <div className="input-row">
          <select id={ids.to} value={to} onChange={(e) => setTo(e.target.value)}>
            {into.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)}
              </option>
            ))}
          </select>
        </div>
      </div>
      {forMe && sources.length > 0 && (
        <div className="field">
          <label htmlFor={ids.from}>{f.from}</label>
          <div className="input-row">
            <select id={ids.from} value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">{f.outside}</option>
              {sources.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a, names)}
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
