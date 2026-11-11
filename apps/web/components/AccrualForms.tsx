'use client';

import { ACCRUAL_KINDS, type AccrualKind, type Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import type { AccrualView, ReleaseResult } from '@/lib/accruals';
import { monthLabel } from '@/lib/fixed-assets';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type M = Messages['accruals'];

async function send(res: Promise<Response>): Promise<{ ok: true; data: unknown } | { ok: false; code?: string }> {
  const r = await res.catch(() => null);
  if (r?.ok) return { ok: true, data: await r.json() };
  return { ok: false, code: ((await r?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code };
}

const json = (body: unknown, key?: string): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
  credentials: 'same-origin',
  body: JSON.stringify(body),
});

const errorText = (code: string | undefined, m: M) => m.errors[(code && code in m.errors ? code : 'generic') as keyof M['errors']];

function Failure({ text }: { text: string | null }) {
  return text ? (
    <div role="alert" className="notice notice-error">
      {text}
    </div>
  ) : null;
}

/** FR-275: an item and its schedule — the expense or income it is, and for money paid or received ahead, where it moved. */
export function NewAccrualForm({
  spaceId,
  expenses,
  incomes,
  money,
  currency,
  locale,
  today,
  m,
  names,
}: {
  spaceId: string;
  expenses: LedgerAccount[];
  incomes: LedgerAccount[];
  money: LedgerAccount[];
  currency: string;
  locale: Locale;
  today: string;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const id = useId();
  const [kind, setKind] = useState<AccrualKind>('accrual');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [counter, setCounter] = useState(expenses[0]?.id ?? '');
  const [moneyId, setMoneyId] = useState(money.find((a) => a.moneyKind === 'bank')?.id ?? money[0]?.id ?? '');
  const [recognizedOn, setRecognizedOn] = useState(today);
  const [firstMonth, setFirstMonth] = useState(today.slice(0, 7));
  const [months, setMonths] = useState('12');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const categories = kind === 'deferred_income' ? incomes : expenses;
  const cash = kind !== 'accrual';

  function pickKind(next: AccrualKind) {
    setKind(next);
    const list = next === 'deferred_income' ? incomes : expenses;
    if (!list.some((a) => a.id === counter)) setCounter(list[0]?.id ?? '');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    if (!amountMinor || amountMinor === '0') return setError(m.form.amountInvalid);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await send(
      fetch(
        `/v1/spaces/${spaceId}/accruals`,
        json({ kind, description, amountMinor, counterAccountId: counter, ...(cash ? { moneyAccountId: moneyId } : {}), recognizedOn, firstMonth, months: Number(months) }, key.current),
      ),
    );
    setBusy(false);
    if (!res.ok) return setError(errorText(res.code, m));
    key.current = null;
    setDescription('');
    setAmount('');
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.form.title}</h2>
      <Failure text={error} />
      <div className="field">
        <label htmlFor={`${id}-kind`}>{m.form.kind}</label>
        <div className="input-row">
          <select id={`${id}-kind`} value={kind} onChange={(e) => pickKind(e.target.value as AccrualKind)}>
            {ACCRUAL_KINDS.map((k) => (
              <option key={k} value={k}>
                {m.kinds[k]}
              </option>
            ))}
          </select>
        </div>
        <span className="hint-text">{m.kindHelp[kind]}</span>
      </div>
      <div className="field">
        <label htmlFor={`${id}-description`}>{m.form.description}</label>
        <div className="input-row">
          <input id={`${id}-description`} required maxLength={160} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-amount`}>{m.form.amount}</label>
        <div className="input-row">
          <input id={`${id}-amount`} inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-counter`}>{kind === 'deferred_income' ? m.form.counterIncome : m.form.counterExpense}</label>
        <div className="input-row">
          <select id={`${id}-counter`} value={counter} onChange={(e) => setCounter(e.target.value)}>
            {categories.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)}
              </option>
            ))}
          </select>
        </div>
      </div>
      {cash && (
        <div className="field">
          <label htmlFor={`${id}-money`}>{m.form.money}</label>
          <div className="input-row">
            <select id={`${id}-money`} value={moneyId} onChange={(e) => setMoneyId(e.target.value)}>
              {money.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a, names)}
                </option>
              ))}
            </select>
          </div>
          <span className="hint-text">{kind === 'prepayment' ? m.form.moneyHelpPrepay : m.form.moneyHelpDeferred}</span>
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-date`}>{m.form.recognizedOn}</label>
        <div className="input-row">
          <input id={`${id}-date`} type="date" required max={today} value={recognizedOn} onChange={(e) => setRecognizedOn(e.target.value)} />
        </div>
        <span className="hint-text">{cash ? m.form.recognizedHelpCash : m.form.recognizedHelpAccrual}</span>
      </div>
      <div className="field">
        <label htmlFor={`${id}-first`}>{m.form.firstMonth}</label>
        <div className="input-row">
          <input id={`${id}-first`} type="month" required value={firstMonth} onChange={(e) => setFirstMonth(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-months`}>{m.form.months}</label>
        <div className="input-row">
          <input id={`${id}-months`} type="number" min={1} max={120} required value={months} onChange={(e) => setMonths(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy || !counter || (cash && !moneyId)}>
        {busy ? m.form.busy : m.form.submit}
      </button>
    </form>
  );
}

/** FR-275: every month not yet posted, through a month that has ended. */
export function ReleaseAccruals({ spaceId, latest, currency, locale, m }: { spaceId: string; latest: string; currency: string; locale: Locale; m: M }) {
  const router = useRouter();
  const id = useId();
  const [through, setThrough] = useState(latest);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/accruals/release`, json({ through })));
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    const run = (res.data as { run: ReleaseResult }).run;
    const parts = [run.posted.length ? format(m.release.done, { count: String(run.posted.length), amount: formatMinor(run.totalMinor, currency, locale) }) : m.release.nothing];
    if (run.refused.length) parts.push(format(m.release.refused, { count: String(run.refused.length), month: monthLabel(run.refused[0]!.period, locale) }));
    setMessage({ ok: run.refused.length === 0, text: parts.join(' ') });
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.release.title}</h2>
      <p className="hint-text">{m.release.help}</p>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={`${id}-through`}>{m.release.through}</label>
        <div className="input-row">
          <input id={`${id}-through`} type="month" required max={latest} value={through} onChange={(e) => setThrough(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.release.busy : m.release.submit}
      </button>
    </form>
  );
}

/** FR-276: the bill — what was accrued reversed, linked; the actual posted; a 0 when the bill never comes. */
export function ReceiptForm({ spaceId, item, money, currency, locale, today, m, names }: { spaceId: string; item: AccrualView; money: LedgerAccount[]; currency: string; locale: Locale; today: string; m: M; names: Messages['accountNames'] }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(today);
  const [actual, setActual] = useState('');
  const [account, setAccount] = useState(money.find((a) => a.moneyKind === 'bank')?.id ?? money[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const actualMinor = parseAmountToMinor(actual || '0', locale, currency);
    if (actualMinor === null) return setError(m.form.amountInvalid);
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/accruals/${item.id}/receipt`, json({ receivedOn: date, actualMinor, ...(actualMinor !== '0' ? { paymentAccountId: account } : {}) })));
    setBusy(false);
    if (!res.ok) return setError(errorText(res.code, m));
    setOpen(false);
    router.refresh();
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)} aria-label={`${m.receipt.title}: ${item.description}`}>
        {m.receipt.title}
      </button>
    );
  }
  return (
    <form className="stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>{m.receipt.title}</h3>
      <p className="hint-text">{m.receipt.help}</p>
      <Failure text={error} />
      <div className="field">
        <label htmlFor={`${id}-date`}>{m.receipt.date}</label>
        <div className="input-row">
          <input id={`${id}-date`} type="date" required min={item.recognizedOn} max={today} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-actual`}>{m.receipt.actual}</label>
        <div className="input-row">
          <input id={`${id}-actual`} inputMode="decimal" required value={actual} onChange={(e) => setActual(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-account`}>{m.receipt.account}</label>
        <div className="input-row">
          <select id={`${id}-account`} value={account} onChange={(e) => setAccount(e.target.value)}>
            {money.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.receipt.busy : m.receipt.submit}
      </button>
    </form>
  );
}

/** AC-27.6: the difference stays in view until someone explains it, in their words. */
export function ExplainDifference({ spaceId, item, m }: { spaceId: string; item: AccrualView; m: M }) {
  const router = useRouter();
  const id = useId();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/accruals/${item.id}/explanation`, json({ note })));
    setBusy(false);
    if (!res.ok) return setError(errorText(res.code, m));
    router.refresh();
  }

  return (
    <form className="stack" onSubmit={submit}>
      <Failure text={error} />
      <div className="field">
        <label htmlFor={`${id}-note`}>{m.explain.label}</label>
        <div className="input-row">
          <input id={`${id}-note`} required minLength={5} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-ghost btn-small" disabled={busy}>
        {busy ? m.explain.busy : m.explain.submit}
      </button>
    </form>
  );
}
