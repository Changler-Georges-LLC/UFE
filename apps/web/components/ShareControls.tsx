'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type M = Messages['household']['shares'];

export interface MemberShareBalance {
  userId: string;
  email: string;
  former?: boolean;
  owedMinor: string;
  charges: { obligationId: string; payee: string; dueOn: string; amountMinor: string }[];
  settlements: { id: string; toAccountId: string; amountMinor: string; settledOn: string }[];
}

/** US-039: what one member owes the household for their shares of bills, and paying it in. */
export function MemberShareRow({
  spaceId,
  member,
  isMe,
  into,
  currency,
  today,
  locale,
  canPay,
  m,
  names,
}: {
  spaceId: string;
  member: MemberShareBalance;
  isMe: boolean;
  into: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  canPay: boolean;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { amount: useId(), to: useId() };
  const money = (minor: string) => formatMinor(minor, currency, locale);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [to, setTo] = useState(into[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const owes = member.owedMinor !== '0';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const amountMinor = amount.trim() ? parseAmountToMinor(amount, locale, currency) : undefined;
    if (amountMinor === null) return setError(m.errors.amount);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/member-shares/${member.userId}/settle`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ toAccountId: to, settledOn: today, ...(amountMinor ? { amountMinor } : {}) }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setOpen(false);
      setAmount('');
      return router.refresh();
    }
    const err = ((await res?.json().catch(() => null)) as { error?: { code?: string; details?: { owedMinor?: string } } } | null)?.error;
    setError(err?.code === 'exceeds_owed' ? format(m.errors.exceeds, { amount: money(err.details?.owedMinor ?? '0') }) : m.errors.generic);
  }

  return (
    <li className="expected-row">
      <div className="expected-line">
        <span className="entry-main">
          <span className="person-name">
            {isMe ? m.you : member.email}
            {member.former && <span className="tag">{m.former}</span>}
          </span>
          <span className="hint-text">{format(m.charged, { count: String(member.charges.length) })}</span>
        </span>
        <span className="num entry-amount">{money(member.owedMinor)}</span>
        {canPay && owes && !open && into.length > 0 && (
          <span className="expected-actions">
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
              {m.pay}
            </button>
          </span>
        )}
      </div>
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
                {m.amount} ({currency === 'DOP' ? 'RD$' : currency})
              </label>
              <div className="input-row">
                <input id={ids.amount} inputMode="decimal" className="num" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={money(member.owedMinor).replace(/[^\d.,]/g, '')} />
              </div>
            </div>
            <div className="field">
              <label htmlFor={ids.to}>{m.into}</label>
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
          </div>
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {m.submit}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
              {m.cancel}
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

/** FR-077: how many days apart the same bill may be recorded and still be one. */
export function WindowSetting({ spaceId, windowDays, m }: { spaceId: string; windowDays: number; m: M }) {
  const router = useRouter();
  const id = useId();
  const [days, setDays] = useState(String(windowDays));
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const n = Number(days);
    if (!Number.isInteger(n) || n < 0 || n > 14) return setMessage({ ok: false, text: m.window.error });
    const res = await fetch(`/v1/spaces/${spaceId}/shared-bills/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ windowDays: n }),
    }).catch(() => null);
    setMessage(res?.ok ? { ok: true, text: m.window.saved } : { ok: false, text: m.errors.generic });
    if (res?.ok) router.refresh();
  }
  return (
    <form className="card" onSubmit={submit} noValidate aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.window.title}</h2>
      <p className="hint-text">{m.window.lead}</p>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={id}>{m.window.days}</label>
        <div className="input-row">
          <input id={id} type="number" min={0} max={14} inputMode="numeric" className="num" value={days} onChange={(e) => setDays(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-ghost">
        {m.window.save}
      </button>
    </form>
  );
}
