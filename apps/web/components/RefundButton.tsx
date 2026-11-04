'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';
import { payFromAccounts, refundable, type SpendView } from '@/lib/spending';

/**
 * US-021: money back for a purchase. It goes back to the purchase's categories — in proportion,
 * or to one of them — and to the account it was paid from unless chosen otherwise. Never income.
 */
export function RefundButton({
  spaceId,
  spend,
  label,
  accounts,
  currency,
  today,
  locale,
  m,
  names,
}: {
  spaceId: string;
  spend: SpendView;
  label: string;
  accounts: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: Messages['spending']['refund'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { amount: useId(), date: useId(), into: useId(), category: useId() };
  const left = refundable(spend);
  const plain = (minor: bigint) => formatMinor(minor.toString(), currency, locale).replace(/[^\d.,]/g, '');
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(plain(left));
  const [date, setDate] = useState(today);
  const [into, setInto] = useState(spend.paymentAccountId);
  const [category, setCategory] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const money = (minor: bigint | string) => formatMinor(minor.toString(), currency, locale);
  const byId = new Map(accounts.map((a) => [a.id, a]));

  if (left === 0n) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const totalMinor = parseAmountToMinor(amount, locale, currency);
    if (!totalMinor) return setError(m.errors.amount);
    if (BigInt(totalMinor) > left) return setError(format(m.errors.exceeds, { amount: money(left) }));
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/refunds`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        spendId: spend.id,
        refundedOn: date,
        depositAccountId: into,
        totalMinor,
        ...(category ? { lines: [{ categoryAccountId: category, amountMinor: totalMinor }] } : {}),
      }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setOpen(false);
      return router.refresh();
    }
    const body = (await res?.json().catch(() => null)) as { error?: { code?: string; details?: { refundableMinor?: string } } } | null;
    setError(
      body?.error?.code === 'refund_exceeds_original'
        ? format(m.errors.exceeds, { amount: money(body.error.details?.refundableMinor ?? '0') })
        : m.errors.generic,
    );
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)} aria-label={`${m.open}: ${label}`}>
        {m.open}
      </button>
    );
  }

  return (
    <form className="settle-form refund-form" onSubmit={submit} noValidate>
      <p className="person-name">{m.title}</p>
      <p className="hint-text">{m.lead}</p>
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
            <input
              id={ids.amount}
              inputMode="decimal"
              className="num"
              autoComplete="off"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              aria-describedby={`${ids.amount}-max`}
            />
          </div>
          <span id={`${ids.amount}-max`} className="hint-text">
            {format(m.max, { amount: money(left) })}
          </span>
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.refundedOn}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} min={spend.spentOn} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.into}>{m.into}</label>
          <div className="input-row">
            <select id={ids.into} value={into} onChange={(e) => setInto(e.target.value)}>
              {payFromAccounts(accounts).map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a, names)}
                </option>
              ))}
            </select>
          </div>
        </div>
        {spend.lines.length > 1 && (
          <div className="field">
            <label htmlFor={ids.category}>{m.category}</label>
            <div className="input-row">
              <select id={ids.category} value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">{m.proportional}</option>
                {spend.lines.map((l) => {
                  const a = byId.get(l.categoryAccountId);
                  return (
                    <option key={l.categoryAccountId} value={l.categoryAccountId}>
                      {a ? accountName(a, names) : '—'}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>
        )}
      </div>
      <div className="settle-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? m.submitting : m.submit}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
          {m.cancel}
        </button>
      </div>
    </form>
  );
}
