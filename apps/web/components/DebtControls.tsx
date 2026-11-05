'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { type DebtView, percentToBps } from '@/lib/debts';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';
import { depositAccounts } from '@/lib/income';
import { payFromAccounts } from '@/lib/spending';

type M = Messages['debts'];

/** FR-053: a payment on a debt; the split is worked out unless the principal is stated. */
export function RepayDebt({
  spaceId,
  debt,
  accounts,
  currency,
  today,
  locale,
  m,
  names,
}: {
  spaceId: string;
  debt: DebtView;
  accounts: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const r = m.repay;
  const ids = { total: useId(), principal: useId(), account: useId(), date: useId(), instalment: useId() };
  const instalment = debt.obligationId && debt.nextInstalment ? debt.nextInstalment : null;
  const dates = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const payers = payFromAccounts(accounts).filter((a) => a.id !== debt.liabilityAccountId);
  const plain = (minor: string) => formatMinor(minor, currency, locale).replace(/[^\d.,]/g, '');
  const [open, setOpen] = useState(false);
  const [total, setTotal] = useState(debt.minimumPaymentMinor ? plain(debt.minimumPaymentMinor) : '');
  const [principal, setPrincipal] = useState('');
  const [account, setAccount] = useState(payers.find((a) => a.moneyKind === 'bank')?.id ?? payers[0]?.id ?? '');
  const [date, setDate] = useState(today);
  // A payment that is the next instalment settles it too, so it stops counting as owed.
  const [isInstalment, setIsInstalment] = useState(Boolean(instalment));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const totalMinor = parseAmountToMinor(total, locale, currency);
    const principalMinor = principal.trim() ? parseAmountToMinor(principal, locale, currency) : undefined;
    if (!totalMinor || principalMinor === null) return setError(m.errors.amount);
    if (principalMinor && BigInt(principalMinor) > BigInt(totalMinor)) return setError(m.errors.split);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const viaInstalment = isInstalment && instalment;
    const res = await fetch(
      viaInstalment
        ? `/v1/spaces/${spaceId}/obligations/${instalment.obligationId}/instances/${instalment.scheduledOn}/pay`
        : `/v1/spaces/${spaceId}/debts/${debt.id}/repayments`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
        credentials: 'same-origin',
        body: JSON.stringify({
          paymentAccountId: account,
          paidOn: date,
          ...(viaInstalment ? { amountMinor: totalMinor } : { totalMinor }),
          ...(principalMinor ? { principalMinor } : {}),
        }),
      },
    ).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setOpen(false);
      setPrincipal('');
      return router.refresh();
    }
    const body = (await res?.json().catch(() => null)) as { error?: { code?: string; details?: { outstandingMinor?: string } } } | null;
    setError(
      body?.error?.code === 'repayment_exceeds_balance'
        ? format(m.errors.exceeds, { amount: formatMinor(body.error.details?.outstandingMinor ?? '0', currency, locale) })
        : body?.error?.code === 'split_mismatch'
          ? m.errors.split
          : m.errors.generic,
    );
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)} aria-label={`${r.open}: ${debt.lender}`}>
        {r.open}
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
          <label htmlFor={ids.total}>
            {r.total} ({currency === 'DOP' ? 'RD$' : currency})
          </label>
          <div className="input-row">
            <input id={ids.total} inputMode="decimal" className="num" autoComplete="off" value={total} onChange={(e) => setTotal(e.target.value)} placeholder="0.00" />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{r.paidOn}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.principal}>{r.principal}</label>
        <div className="input-row">
          <input
            id={ids.principal}
            inputMode="decimal"
            className="num"
            autoComplete="off"
            value={principal}
            onChange={(e) => setPrincipal(e.target.value)}
            aria-describedby={`${ids.principal}-help`}
          />
        </div>
        <span id={`${ids.principal}-help`} className="hint-text">
          {r.principalHelp}
        </span>
      </div>
      {instalment && (
        <div className="check-field">
          <input id={ids.instalment} type="checkbox" checked={isInstalment} onChange={(e) => setIsInstalment(e.target.checked)} />
          <label htmlFor={ids.instalment}>{format(r.isInstalment, { date: dates.format(new Date(`${instalment.dueOn}T00:00:00Z`)) })}</label>
        </div>
      )}
      <div className="field">
        <label htmlFor={ids.account}>{r.account}</label>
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
      <div className="settle-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? r.working : r.submit}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
          {r.cancel}
        </button>
      </div>
    </form>
  );
}

/** US-024: a loan received today into an account, or one from before with what is still owed. */
export function DebtForm({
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
  const ids = {
    lender: useId(),
    principal: useId(),
    rate: useId(),
    term: useId(),
    minimum: useId(),
    day: useId(),
    date: useId(),
    fees: useId(),
    received: useId(),
    into: useId(),
    balance: useId(),
  };
  const deposits = depositAccounts(accounts);
  const [lender, setLender] = useState('');
  const [principal, setPrincipal] = useState('');
  const [rate, setRate] = useState('');
  const [term, setTerm] = useState('');
  const [minimum, setMinimum] = useState('');
  const [day, setDay] = useState('');
  const [date, setDate] = useState(today);
  const [fees, setFees] = useState('');
  const [received, setReceived] = useState(true);
  const [into, setInto] = useState(deposits.find((a) => a.moneyKind === 'bank')?.id ?? deposits[0]?.id ?? '');
  const [balance, setBalance] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const principalMinor = parseAmountToMinor(principal, locale, currency);
    const bps = percentToBps(rate);
    const minimumMinor = minimum.trim() ? parseAmountToMinor(minimum, locale, currency) : undefined;
    const feesMinor = fees.trim() ? parseAmountToMinor(fees, locale, currency) : undefined;
    const balanceMinor = !received && balance.trim() ? parseAmountToMinor(balance, locale, currency) : undefined;
    const dayNumber = day.trim() ? Number(day) : undefined;
    const termNumber = term.trim() ? Number(term) : undefined;
    if (!lender.trim()) return setMessage({ ok: false, text: m.errors.lender });
    if (!principalMinor || minimumMinor === null || feesMinor === null || balanceMinor === null) return setMessage({ ok: false, text: m.errors.amount });
    if (bps === null) return setMessage({ ok: false, text: m.errors.rate });
    if (dayNumber !== undefined && !(Number.isInteger(dayNumber) && dayNumber >= 1 && dayNumber <= 31)) return setMessage({ ok: false, text: m.errors.day });
    if ((minimumMinor === undefined) !== (dayNumber === undefined)) return setMessage({ ok: false, text: m.errors.dayAndPayment });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/debts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        lender: lender.trim(),
        principalMinor,
        annualRateBps: bps,
        startsOn: date,
        ...(termNumber ? { termMonths: termNumber } : {}),
        ...(minimumMinor ? { minimumPaymentMinor: minimumMinor, paymentDay: dayNumber } : {}),
        ...(feesMinor ? { feesMinor } : {}),
        ...(received ? { receivedIntoAccountId: into } : balanceMinor ? { balanceMinor } : {}),
      }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setMessage({ ok: true, text: format(f.saved, { lender: lender.trim() }) });
      setLender('');
      setPrincipal('');
      setRate('');
      setMinimum('');
      setDay('');
      setTerm('');
      setFees('');
      setBalance('');
      return router.refresh();
    }
    key.current = null;
    setMessage({ ok: false, text: m.errors.generic });
  }

  const field = (id: string, label: string, value: string, set: (v: string) => void, extra: Record<string, string> = {}) => (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="input-row">
        <input id={id} autoComplete="off" value={value} onChange={(e) => set(e.target.value)} {...extra} />
      </div>
    </div>
  );

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="debt-form-title">
      <h2 id="debt-form-title">{f.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      {field(ids.lender, f.lender, lender, setLender, { maxLength: '120', placeholder: f.lenderHint })}
      <div className="field-row">
        {field(ids.principal, `${f.principal} (${currency === 'DOP' ? 'RD$' : currency})`, principal, setPrincipal, { inputMode: 'decimal', className: 'num', placeholder: '0.00' })}
        {field(ids.rate, f.rate, rate, setRate, { inputMode: 'decimal', className: 'num', placeholder: f.rateHint })}
      </div>
      <div className="field-row">
        {field(ids.minimum, f.minimum, minimum, setMinimum, { inputMode: 'decimal', className: 'num', placeholder: '0.00' })}
        {field(ids.day, f.paymentDay, day, setDay, { inputMode: 'numeric', className: 'num' })}
      </div>
      <div className="field-row">
        {field(ids.term, f.term, term, setTerm, { inputMode: 'numeric', className: 'num' })}
        <div className="field">
          <label htmlFor={ids.date}>{f.startsOn}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="check-field">
        <input id={ids.received} type="checkbox" checked={received} onChange={(e) => setReceived(e.target.checked)} />
        <label htmlFor={ids.received}>{f.receivedToday}</label>
      </div>
      {received ? (
        <div className="field-row">
          <div className="field">
            <label htmlFor={ids.into}>{f.receivedInto}</label>
            <div className="input-row">
              <select id={ids.into} value={into} onChange={(e) => setInto(e.target.value)}>
                {deposits.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountName(a, names)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {field(ids.fees, f.fees, fees, setFees, { inputMode: 'decimal', className: 'num', placeholder: '0.00' })}
        </div>
      ) : (
        <div className="field">
          <label htmlFor={ids.balance}>{f.balance}</label>
          <div className="input-row">
            <input id={ids.balance} inputMode="decimal" className="num" autoComplete="off" value={balance} onChange={(e) => setBalance(e.target.value)} aria-describedby={`${ids.balance}-help`} />
          </div>
          <span id={`${ids.balance}-help`} className="hint-text">
            {f.balanceHelp}
          </span>
        </div>
      )}
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? f.submitting : f.submit}
      </button>
    </form>
  );
}
