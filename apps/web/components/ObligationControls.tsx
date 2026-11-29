'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';
import { COMMON_DESTINATIONS, countryName, type DueInstance, instancePath, RECORDABLE_KINDS, REPEATING_CADENCES } from '@/lib/obligations';
import { payFromAccounts, spendCategories } from '@/lib/spending';

type M = Messages['obligations'];
type Action = 'pay' | 'markPaid' | 'skip' | 'amend';

/** One instance still owed: pay it, say it was paid elsewhere, skip it with a reason, or change it this time. */
export function InstanceRow({
  spaceId,
  instance,
  accounts,
  currency,
  today,
  locale,
  m,
  names,
  note,
}: {
  spaceId: string;
  instance: DueInstance;
  /** Said under the date when it falls on a day nobody works. */
  note?: string | null;
  accounts: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { account: useId(), amount: useId(), date: useId(), text: useId() };
  const plain = (minor: string) => formatMinor(minor, currency, locale).replace(/[^\d.,]/g, '');
  const money = (minor: string) => formatMinor(minor, currency, locale);
  const dates = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const payers = payFromAccounts(accounts);
  const [action, setAction] = useState<Action | null>(null);
  const [account, setAccount] = useState(payers.find((a) => a.moneyKind === 'bank')?.id ?? payers[0]?.id ?? '');
  const [amount, setAmount] = useState(plain(instance.amountMinor));
  const [date, setDate] = useState(action === 'amend' ? instance.dueOn : today);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const a = m.actions;
  const label = `${instance.payee}, ${dates.format(new Date(`${instance.dueOn}T00:00:00Z`))}`;

  function open(next: Action) {
    setAction(next);
    setError(null);
    setText('');
    setAmount(plain(instance.amountMinor));
    setDate(next === 'amend' ? instance.dueOn : today);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    let path: string;
    let method = 'POST';
    let body: Record<string, string>;
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    if (action === 'pay') {
      if (!amountMinor) return setError(m.errors.amount);
      path = instancePath(spaceId, instance, 'pay');
      body = { paymentAccountId: account, paidOn: date, amountMinor };
    } else if (action === 'markPaid') {
      path = instancePath(spaceId, instance, 'mark-paid');
      body = { paidOn: date, ...(text.trim() ? { note: text.trim() } : {}) };
    } else if (action === 'skip') {
      if (!text.trim()) return setError(m.errors.reason);
      path = instancePath(spaceId, instance, 'skip');
      body = { reason: text.trim() };
    } else {
      if (!amountMinor) return setError(m.errors.amount);
      path = instancePath(spaceId, instance);
      method = 'PATCH';
      body = { amountMinor, dueOn: date };
    }
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(path, {
      method,
      headers: { 'content-type': 'application/json', ...(action === 'pay' ? { 'idempotency-key': key.current } : {}) },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setAction(null);
      return router.refresh();
    }
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setError(code === 'already_settled' ? m.errors.settled : m.errors.generic);
  }

  const button = (which: Action, text: string) => (
    <button
      type="button"
      className="btn btn-ghost btn-small"
      aria-expanded={action === which}
      aria-label={`${text}: ${label}`}
      onClick={() => open(which)}
    >
      {text}
    </button>
  );

  return (
    <li className={`expected-row obligation-row is-${instance.state}`}>
      <div className="expected-line">
        <span className="entry-main">
          <span className="person-name">
            {instance.payee}
            {instance.amended && <span className="tag">{m.amended}</span>}
          </span>
          <span className="hint-text">
            {m.states[instance.state]} · {dates.format(new Date(`${instance.dueOn}T00:00:00Z`))}
          </span>
          {note && <span className="hint-text non-working-note">{note}</span>}
        </span>
        <span className="num entry-amount">{money(instance.amountMinor)}</span>
        <span className="expected-actions">
          {button('pay', a.pay)}
          {button('markPaid', a.markPaid)}
          {button('skip', a.skip)}
          {button('amend', a.amend)}
        </span>
      </div>
      {action && (
        <form className="settle-form" onSubmit={submit} noValidate>
          {error && (
            <div className="notice notice-error" role="alert">
              {error}
            </div>
          )}
          {action === 'markPaid' && <p className="hint-text">{m.markForm.help}</p>}
          {(action === 'pay' || action === 'amend') && (
            <div className="field-row">
              <div className="field">
                <label htmlFor={ids.amount}>
                  {action === 'pay' ? m.payForm.amount : m.amendForm.amount} ({currency === 'DOP' ? 'RD$' : currency})
                </label>
                <div className="input-row">
                  <input id={ids.amount} inputMode="decimal" className="num" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor={ids.date}>{action === 'pay' ? m.payForm.paidOn : m.amendForm.dueOn}</label>
                <div className="input-row">
                  <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </div>
              </div>
            </div>
          )}
          {action === 'pay' && (
            <div className="field">
              <label htmlFor={ids.account}>{m.payForm.account}</label>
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
          )}
          {action === 'markPaid' && (
            <div className="field-row">
              <div className="field">
                <label htmlFor={ids.date}>{m.markForm.paidOn}</label>
                <div className="input-row">
                  <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor={ids.text}>{m.markForm.note}</label>
                <div className="input-row">
                  <input id={ids.text} maxLength={200} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
                </div>
              </div>
            </div>
          )}
          {action === 'skip' && (
            <div className="field">
              <label htmlFor={ids.text}>{m.skipForm.reason}</label>
              <div className="input-row">
                <input id={ids.text} maxLength={200} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} placeholder={m.skipForm.reasonHint} />
              </div>
            </div>
          )}
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {busy
                ? a.working
                : action === 'pay'
                  ? m.payForm.submit
                  : action === 'markPaid'
                    ? m.markForm.submit
                    : action === 'skip'
                      ? m.skipForm.submit
                      : m.amendForm.submit}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setAction(null)} disabled={busy}>
              {a.cancel}
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

/** Ends a recurring obligation — a subscription cancelled. Past instances stay as they were. */
export function StopObligation({ spaceId, obligationId, label, m }: { spaceId: string; obligationId: string; label: string; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function stop() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/obligations/${obligationId}/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: '{}',
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) return router.refresh();
    if (res?.status === 401) return router.replace('/entrar');
    // Never fail in silence: say why it did not stop.
    const code = res ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
    setError(code === 'ends_before_start' ? m.stopFailedSettled : m.stopFailed);
  }
  return (
    <>
      <button type="button" className="btn btn-ghost btn-small" onClick={stop} disabled={busy} aria-label={`${m.stop}: ${label}`}>
        {busy ? m.stopping : m.stop}
      </button>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

/** US-023: a bill or subscription with its date and how often it comes back. */
export function ObligationForm({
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
  const ids = { kind: useId(), payee: useId(), amount: useId(), category: useId(), cadence: useId(), day: useId(), date: useId(), note: useId(), country: useId() };
  const categories = spendCategories(accounts);
  const [kind, setKind] = useState<(typeof RECORDABLE_KINDS)[number]>('recurring_bill');
  const [payee, setPayee] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState(categories.find((c) => c.templateKey === 'utilities')?.id ?? categories[0]?.id ?? '');
  const [cadence, setCadence] = useState<(typeof REPEATING_CADENCES)[number]>('monthly');
  const [day, setDay] = useState(today.slice(8, 10).replace(/^0/, ''));
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  // US-038: support to a relative, and where it goes ('' — within the country).
  const [country, setCountry] = useState('');
  const support = kind === 'family_support';
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const once = kind === 'one_off';

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    const dayNumber = Number(day);
    if (!payee.trim()) return setMessage({ ok: false, text: m.errors.payee });
    if (!amountMinor) return setMessage({ ok: false, text: m.errors.amount });
    if (!once && cadence === 'monthly' && !(Number.isInteger(dayNumber) && dayNumber >= 1 && dayNumber <= 31)) {
      return setMessage({ ok: false, text: m.errors.day });
    }
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/obligations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        kind,
        payee: payee.trim(),
        amountMinor,
        startsOn: date,
        ...(category ? { categoryAccountId: category } : {}),
        ...(once ? {} : { cadence, ...(cadence === 'monthly' ? { dayOfMonth: dayNumber } : {}) }),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(support && country ? { destinationCountry: country } : {}),
      }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      // US-039: someone else had already recorded it — this request joined it rather than doubling it.
      const merged = ((await res.json().catch(() => null)) as { obligation?: { merged?: boolean } } | null)?.obligation?.merged;
      setMessage({ ok: true, text: format(merged ? f.merged : f.saved, { payee: payee.trim() }) });
      setPayee('');
      setAmount('');
      setNote('');
      return router.refresh();
    }
    setMessage({ ok: false, text: m.errors.generic });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="obligation-form-title">
      <h2 id="obligation-form-title">{f.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={ids.kind}>{f.kind}</label>
        <div className="input-row">
          <select
            id={ids.kind}
            value={kind}
            onChange={(e) => {
              const next = e.target.value as typeof kind;
              setKind(next);
              // Support goes to the family-support category, or the dependents', where the chart has one.
              const supportCategory = categories.find((c) => c.templateKey === 'family_support') ?? categories.find((c) => c.templateKey === 'dependents');
              if (next === 'family_support' && supportCategory) setCategory(supportCategory.id);
            }}
          >
            {RECORDABLE_KINDS.map((k) => (
              <option key={k} value={k}>
                {m.kinds[k]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.payee}>{support ? f.recipient : f.payee}</label>
        <div className="input-row">
          <input
            id={ids.payee}
            maxLength={120}
            autoComplete="off"
            value={payee}
            onChange={(e) => setPayee(e.target.value)}
            placeholder={support ? f.recipientHint : f.payeeHint}
          />
        </div>
      </div>
      {support && (
        <div className="field">
          <label htmlFor={ids.country}>{f.country}</label>
          <div className="input-row">
            <select id={ids.country} value={country} onChange={(e) => setCountry(e.target.value)}>
              <option value="">{f.countryHome}</option>
              {COMMON_DESTINATIONS.map((c) => (
                <option key={c} value={c}>
                  {countryName(c, locale)}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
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
          <label htmlFor={ids.date}>{once ? f.dueOn : f.startsOn}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>
      {!once && (
        <div className="field-row">
          <div className="field">
            <label htmlFor={ids.cadence}>{f.cadence}</label>
            <div className="input-row">
              <select id={ids.cadence} value={cadence} onChange={(e) => setCadence(e.target.value as typeof cadence)}>
                {REPEATING_CADENCES.map((c) => (
                  <option key={c} value={c}>
                    {f.cadenceNames[c]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {cadence === 'monthly' && (
            <div className="field">
              <label htmlFor={ids.day}>{f.dayOfMonth}</label>
              <div className="input-row">
                <input id={ids.day} inputMode="numeric" className="num" value={day} onChange={(e) => setDay(e.target.value)} />
              </div>
            </div>
          )}
        </div>
      )}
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
