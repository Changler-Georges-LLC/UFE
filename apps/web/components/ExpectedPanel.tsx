'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { depositAccounts, type ExpectedItem, type IncomeOutlook, settlePath } from '@/lib/income';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type Open = { key: string; action: 'receive' | 'skip' } | null;

/**
 * US-019: what you expect, kept apart from what you have (FR-040). Missed dates come first as
 * findings (AC-04.7); each item can be marked received — which posts the income — or not coming.
 */
export function ExpectedPanel({
  spaceId,
  currency,
  locale,
  outlook,
  accounts,
  days,
  canEdit,
  m,
  names,
}: {
  spaceId: string;
  currency: string;
  locale: Locale;
  outlook: IncomeOutlook;
  accounts: LedgerAccount[];
  days: number;
  canEdit: boolean;
  m: Messages['income']['expected'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const [open, setOpen] = useState<Open>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  const money = (minor: string) => formatMinor(minor, currency, locale);
  const dates = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const day = (iso: string) => dates.format(new Date(`${iso}T00:00:00Z`));
  const { upcoming, missed, settled, rules } = outlook;

  async function stop(ruleId: string) {
    setStopping(ruleId);
    await fetch(`/v1/spaces/${spaceId}/income-rules/${ruleId}/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: '{}',
    }).catch(() => null);
    setStopping(null);
    router.refresh();
  }

  const row = (item: ExpectedItem, missedRow: boolean) => (
    <li key={item.key} className={`expected-row ${missedRow ? 'is-missed' : ''}`}>
      <div className="expected-line">
        <span className="entry-main">
          <span className="person-name">{item.source}</span>
          <span className="hint-text">
            {missedRow ? format(m.missedItem, { amount: money(item.amountMinor), source: item.source, date: day(item.dueOn) }) : day(item.dueOn)}
          </span>
        </span>
        {!missedRow && <span className="num entry-amount">{money(item.amountMinor)}</span>}
        {canEdit && (
          <span className="expected-actions">
            <button
              type="button"
              className="btn btn-ghost btn-small"
              aria-expanded={open?.key === item.key && open.action === 'receive'}
              aria-label={`${m.arrived}: ${item.source}, ${day(item.dueOn)}`}
              onClick={() => setOpen({ key: item.key, action: 'receive' })}
            >
              {m.arrived}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              aria-expanded={open?.key === item.key && open.action === 'skip'}
              aria-label={`${m.wontCome}: ${item.source}, ${day(item.dueOn)}`}
              onClick={() => setOpen({ key: item.key, action: 'skip' })}
            >
              {m.wontCome}
            </button>
          </span>
        )}
      </div>
      {open?.key === item.key && (
        <SettleForm
          spaceId={spaceId}
          item={item}
          action={open.action}
          currency={currency}
          locale={locale}
          accounts={accounts}
          today={outlook.asOf}
          m={m}
          names={names}
          onDone={() => {
            setOpen(null);
            router.refresh();
          }}
          onCancel={() => setOpen(null)}
        />
      )}
    </li>
  );

  return (
    <section className="card wide-card expected-panel" aria-labelledby="expected-title">
      <div className="card-head">
        <h2 id="expected-title">{m.title}</h2>
        <span className="tag">{m.notSpendable}</span>
      </div>
      <p className="hint-text">{m.lead}</p>

      {missed.length > 0 && (
        <div className="expected-findings" role="region" aria-labelledby="missed-title">
          <h3 id="missed-title" className="subhead">
            {m.missedTitle}
          </h3>
          <p className="hint-text">{m.missedLead}</p>
          <ul className="entries">{missed.map((i) => row(i, true))}</ul>
        </div>
      )}

      <h3 className="subhead">{m.upcomingTitle}</h3>
      {upcoming.length === 0 ? (
        <p className="hint-text">{format(m.upcomingEmpty, { days: String(days) })}</p>
      ) : (
        <>
          <p className="expected-total">{format(m.upcomingTotal, { amount: money(outlook.totals.upcomingMinor), date: day(outlook.through) })}</p>
          <ul className="entries">{upcoming.map((i) => row(i, false))}</ul>
        </>
      )}

      {rules.length > 0 && (
        <>
          <h3 className="subhead">{m.rulesTitle}</h3>
          <ul className="entries">
            {rules.map((r) => (
              <li key={r.id} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{r.source}</span>
                  <span className="hint-text">
                    {format(m.repeats[r.cadence], { day: String(r.dayOfMonth ?? '') })}
                    {' · '}
                    {r.nextDueOn ? format(m.next, { date: day(r.nextDueOn) }) : r.endsOn ? format(m.ended, { date: day(r.endsOn) }) : ''}
                  </span>
                </span>
                <span className="num entry-amount">{money(r.amountMinor)}</span>
                {canEdit && r.nextDueOn && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    aria-label={`${m.stop}: ${r.source}`}
                    onClick={() => stop(r.id)}
                    disabled={stopping !== null}
                  >
                    {stopping === r.id ? m.stopping : m.stop}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {settled.length > 0 && (
        <>
          <h3 className="subhead">{m.settledTitle}</h3>
          <ul className="entries">
            {settled.map((i) => (
              <li key={i.key} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{i.source}</span>
                  <span className="hint-text">
                    {day(i.dueOn)} ·{' '}
                    {i.state === 'skipped'
                      ? format(m.skipped, { reason: i.skipReason ?? '' })
                      : i.receivedMinor
                        ? format(m.receivedDifferent, { amount: money(i.receivedMinor) })
                        : m.received}
                  </span>
                </span>
                <span className={`num entry-amount ${i.state === 'skipped' ? 'muted' : ''}`}>{money(i.amountMinor)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function SettleForm({
  spaceId,
  item,
  action,
  currency,
  locale,
  accounts,
  today,
  m,
  names,
  onDone,
  onCancel,
}: {
  spaceId: string;
  item: ExpectedItem;
  action: 'receive' | 'skip';
  currency: string;
  locale: Locale;
  accounts: LedgerAccount[];
  today: string;
  m: Messages['income']['expected'];
  names: Messages['accountNames'];
  onDone: () => void;
  onCancel: () => void;
}) {
  const ids = { deposit: useId(), amount: useId(), date: useId(), reason: useId() };
  const deposits = depositAccounts(accounts);
  const [deposit, setDeposit] = useState(deposits.find((a) => a.moneyKind === 'bank')?.id ?? deposits[0]?.id ?? '');
  // Prefilled with what was expected, in the way the person types amounts.
  const [amount, setAmount] = useState(formatMinor(item.amountMinor, currency, locale).replace(/[^\d.,]/g, ''));
  const [date, setDate] = useState(today);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    let body: Record<string, string>;
    if (action === 'receive') {
      const amountMinor = parseAmountToMinor(amount, locale, currency);
      if (!amountMinor) return setError(m.errors.amount);
      body = { depositAccountId: deposit, receivedOn: date, amountMinor };
    } else {
      if (!reason.trim()) return setError(m.errors.reason);
      body = { reason: reason.trim() };
    }
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(settlePath(spaceId, item, action), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) return onDone();
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setError(code === 'already_settled' ? m.errors.settled : m.errors.generic);
  }

  return (
    <form className="settle-form" onSubmit={submit} noValidate>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      {action === 'receive' ? (
        <>
          <p className="hint-text">{m.arrivedTitle}</p>
          <div className="field-row">
            <div className="field">
              <label htmlFor={ids.amount}>
                {m.amountLabel} ({currency === 'DOP' ? 'RD$' : currency})
              </label>
              <div className="input-row">
                <input id={ids.amount} inputMode="decimal" className="num" value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" />
              </div>
            </div>
            <div className="field">
              <label htmlFor={ids.date}>{m.receivedOn}</label>
              <div className="input-row">
                <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
          </div>
          <div className="field">
            <label htmlFor={ids.deposit}>{m.deposit}</label>
            <div className="input-row">
              <select id={ids.deposit} value={deposit} onChange={(e) => setDeposit(e.target.value)}>
                {deposits.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountName(a, names)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </>
      ) : (
        <div className="field">
          <label htmlFor={ids.reason}>{m.reason}</label>
          <div className="input-row">
            <input id={ids.reason} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={m.reasonHint} autoComplete="off" />
          </div>
        </div>
      )}
      <div className="settle-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? m.saving : action === 'receive' ? m.confirmArrived : m.confirmSkip}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={onCancel} disabled={busy}>
          {m.cancel}
        </button>
      </div>
    </form>
  );
}
