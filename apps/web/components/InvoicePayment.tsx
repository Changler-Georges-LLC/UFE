'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type M = Messages['sales']['payment'];
// The labels are shared by an invoice's payment and a bill's (US-044 passes its own).

/**
 * US-042 / FR-087: money received against an invoice, in part or in full. What is left shows before
 * and after; an early-settlement discount is entered as its own amount (FR-094).
 */
export function InvoicePayment({
  spaceId,
  saleId,
  path,
  allowDiscount = true,
  reference,
  outstandingMinor,
  money,
  currency,
  today,
  locale,
  m,
  names,
}: {
  spaceId: string;
  saleId: string;
  /** The payments endpoint; an invoice's by default (US-044 passes a bill's). */
  path?: string;
  /** Early-settlement discounts apply to invoices (FR-094), not to paying a supplier. */
  allowDiscount?: boolean;
  reference: string;
  outstandingMinor: string;
  money: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { amount: useId(), account: useId(), date: useId(), discount: useId() };
  const fmt = (minor: bigint | string) => formatMinor(minor.toString(), currency, locale);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [discount, setDiscount] = useState('');
  const [account, setAccount] = useState(money.find((a) => a.moneyKind === 'bank')?.id ?? money[0]?.id ?? '');
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  const owed = BigInt(outstandingMinor);
  const amountMinor = amount.trim() ? parseAmountToMinor(amount, locale, currency) : null;
  const discountMinor = discount.trim() ? parseAmountToMinor(discount, locale, currency) : null;
  const paying = (amount.trim() ? (amountMinor ? BigInt(amountMinor) : 0n) : owed - (discountMinor ? BigInt(discountMinor) : 0n)) + (discountMinor ? BigInt(discountMinor) : 0n);
  const left = owed - paying;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (amount.trim() && !amountMinor) return setError(m.errors.amount);
    if (discount.trim() && !discountMinor) return setError(m.errors.amount);
    if (left < 0n) return setError(format(m.errors.exceeds, { amount: fmt(owed) }));
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(path ?? `/v1/spaces/${spaceId}/sales/${saleId}/payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ moneyAccountId: account, paidOn: date, ...(amountMinor ? { amountMinor } : {}), ...(discountMinor ? { discountMinor } : {}) }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setOpen(false);
      setAmount('');
      setDiscount('');
      return router.refresh();
    }
    const err = ((await res?.json().catch(() => null)) as { error?: { code?: string; details?: { owedMinor?: string } } } | null)?.error;
    setError(
      err?.code === 'exceeds_owed'
        ? format(m.errors.exceeds, { amount: fmt(err.details?.owedMinor ?? '0') })
        : err?.code === 'paid_before_sale'
          ? m.errors.beforeSale
          : m.errors.generic,
    );
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)} aria-label={`${m.open}: ${reference}`}>
        {m.open}
      </button>
    );
  }

  return (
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
            <input id={ids.amount} inputMode="decimal" className="num" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={fmt(owed).replace(/[^\d.,]/g, '')} aria-describedby={`${ids.amount}-help`} />
          </div>
          <span id={`${ids.amount}-help`} className="hint-text">
            {m.amountHelp}
          </span>
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.account}>{m.into}</label>
          <div className="input-row">
            <select id={ids.account} value={account} onChange={(e) => setAccount(e.target.value)}>
              {money.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a, names)}
                </option>
              ))}
            </select>
          </div>
        </div>
        {allowDiscount && (
        <div className="field">
          <label htmlFor={ids.discount}>{m.discount}</label>
          <div className="input-row">
            <input id={ids.discount} inputMode="decimal" className="num" autoComplete="off" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0.00" aria-describedby={`${ids.discount}-help`} />
          </div>
          <span id={`${ids.discount}-help`} className="hint-text">
            {m.discountHelp}
          </span>
        </div>
        )}
      </div>
      <p className={`hint-text ${left < 0n ? 'budget-over' : ''}`}>{left <= 0n ? (left === 0n ? m.settles : format(m.errors.exceeds, { amount: fmt(owed) })) : format(m.leaves, { amount: fmt(left) })}</p>
      <div className="settle-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? m.working : m.submit}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
          {m.cancel}
        </button>
      </div>
    </form>
  );
}
