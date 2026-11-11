'use client';

import { convertMinor, type Locale, parseRate } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import type { FxPolicyView } from '@/lib/fx';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type M = Messages['fx'];

async function send(res: Promise<Response>): Promise<{ ok: true } | { ok: false; code?: string }> {
  const r = await res.catch(() => null);
  if (r?.ok) return { ok: true };
  return { ok: false, code: ((await r?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code };
}

const json = (body: unknown, key?: string): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
  credentials: 'same-origin',
  body: JSON.stringify(body),
});

const errorText = (code: string | undefined, m: M) => m.errors[(code && code in m.errors ? code : 'generic') as keyof M['errors']];

function Message({ message }: { message: { ok: boolean; text: string } | null }) {
  return <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>;
}

/**
 * FR-024: money in or out of an account held in another currency, against a peso account — the foreign
 * amount, the rate and its source go with the entry, and the pesos are worked out exactly, never typed.
 */
export function ForeignMovementForm({
  spaceId,
  foreign,
  counters,
  functional,
  locale,
  today,
  m,
  names,
}: {
  spaceId: string;
  foreign: LedgerAccount[];
  counters: LedgerAccount[];
  functional: string;
  locale: Locale;
  today: string;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const id = useId();
  const [accountId, setAccountId] = useState(foreign[0]?.id ?? '');
  const [direction, setDirection] = useState<'in' | 'out'>('in');
  const [amount, setAmount] = useState('');
  const [rate, setRate] = useState('');
  const [rateSource, setRateSource] = useState('');
  const [counterId, setCounterId] = useState(counters.find((a) => a.templateKey === 'sales')?.id ?? counters[0]?.id ?? '');
  const [date, setDate] = useState(today);
  const [description, setDescription] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const account = foreign.find((a) => a.id === accountId);
  const currency = account?.currency ?? 'USD';
  const foreignMinor = amount.trim() ? parseAmountToMinor(amount, locale, currency) : null;
  const pesos = foreignMinor && parseRate(rate.trim()) !== null ? convertMinor(BigInt(foreignMinor), rate.trim()).toString() : null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!foreignMinor || !pesos || pesos === '0' || !rateSource.trim()) return setMessage({ ok: false, text: m.movement.amountInvalid });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const into = direction === 'in';
    const res = await send(
      fetch(
        `/v1/spaces/${spaceId}/entries`,
        json(
          {
            date,
            description: description.trim() || (into ? m.movement.in : m.movement.out),
            fx: { currency, rate: rate.trim(), rateSource: rateSource.trim() },
            lines: [
              { accountId, direction: into ? 'debit' : 'credit', amountMinor: pesos, foreignAmountMinor: foreignMinor },
              { accountId: counterId, direction: into ? 'credit' : 'debit', amountMinor: pesos },
            ],
          },
          key.current,
        ),
      ),
    );
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    key.current = null;
    setAmount('');
    setDescription('');
    setMessage({ ok: true, text: m.movement.done });
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.movement.title}</h2>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-account`}>{m.movement.account}</label>
        <div className="input-row">
          <select id={`${id}-account`} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {foreign.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)} ({a.currency})
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-direction`}>{m.movement.direction}</label>
        <div className="input-row">
          <select id={`${id}-direction`} value={direction} onChange={(e) => setDirection(e.target.value as 'in' | 'out')}>
            <option value="in">{m.movement.in}</option>
            <option value="out">{m.movement.out}</option>
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-amount`}>{format(m.movement.amount, { currency })}</label>
        <div className="input-row">
          <input id={`${id}-amount`} inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-rate`}>{format(m.movement.rate, { currency })}</label>
        <div className="input-row">
          <input id={`${id}-rate`} inputMode="decimal" required value={rate} onChange={(e) => setRate(e.target.value)} placeholder="60.25" />
        </div>
        {pesos && <span className="hint-text">{format(m.movement.pesos, { amount: formatMinor(pesos, functional, locale) })}</span>}
      </div>
      <div className="field">
        <label htmlFor={`${id}-source`}>{m.movement.rateSource}</label>
        <div className="input-row">
          <input id={`${id}-source`} required maxLength={160} value={rateSource} onChange={(e) => setRateSource(e.target.value)} placeholder={m.policy.rateSourceHint} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-counter`}>{m.movement.counter}</label>
        <div className="input-row">
          <select id={`${id}-counter`} value={counterId} onChange={(e) => setCounterId(e.target.value)}>
            {counters.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)}
              </option>
            ))}
          </select>
        </div>
        <span className="hint-text">{m.movement.counterHelp}</span>
      </div>
      <div className="field">
        <label htmlFor={`${id}-date`}>{m.movement.date}</label>
        <div className="input-row">
          <input id={`${id}-date`} type="date" required max={today} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-description`}>{m.movement.description}</label>
        <div className="input-row">
          <input id={`${id}-description`} maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy || !accountId || !counterId}>
        {busy ? m.movement.busy : m.movement.submit}
      </button>
    </form>
  );
}

/** FR-277: the balances by name, where the closing rate comes from, and the account the difference goes to. */
export function FxPolicyForm({
  spaceId,
  policy,
  current,
  foreign,
  postings,
  m,
  names,
}: {
  spaceId: string;
  policy: FxPolicyView | null;
  /** The version in force, in words. */
  current: string;
  foreign: LedgerAccount[];
  postings: LedgerAccount[];
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const id = useId();
  const [chosen, setChosen] = useState<string[]>(policy?.accountIds ?? foreign.map((a) => a.id));
  const [rateSource, setRateSource] = useState(policy?.rateSource ?? '');
  const [postingId, setPostingId] = useState(policy?.postingAccountId ?? postings.find((a) => a.templateKey === 'fx_differences')?.id ?? postings[0]?.id ?? '');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/fx/policy`, json({ accountIds: chosen, rateSource, postingAccountId: postingId })));
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setMessage(null);
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.policy.title}</h2>
      <p>{current}</p>
      <p className="hint-text">{m.policy.monetaryOnly}</p>
      <Message message={message} />
      <fieldset className="sharing-members">
        <legend>{m.policy.accounts}</legend>
        {foreign.map((a) => (
          <label key={a.id} className="check-field">
            <input type="checkbox" checked={chosen.includes(a.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, a.id] : chosen.filter((x) => x !== a.id))} />
            <span>
              {accountName(a, names)} ({a.currency})
            </span>
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor={`${id}-source`}>{m.policy.rateSource}</label>
        <div className="input-row">
          <input id={`${id}-source`} required minLength={3} maxLength={160} value={rateSource} onChange={(e) => setRateSource(e.target.value)} placeholder={m.policy.rateSourceHint} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-posting`}>{m.policy.posting}</label>
        <div className="input-row">
          <select id={`${id}-posting`} value={postingId} onChange={(e) => setPostingId(e.target.value)}>
            {postings.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy || chosen.length === 0}>
        {busy ? m.policy.busy : m.policy.submit}
      </button>
    </form>
  );
}

/** FR-278: a month's closing rate for each currency the policy names — one new entry per currency. */
export function RevaluationForm({ spaceId, currencies, latest, m }: { spaceId: string; currencies: string[]; latest: string; m: M }) {
  const router = useRouter();
  const id = useId();
  const [month, setMonth] = useState(latest);
  const [rates, setRates] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/fx/revaluations`, json({ month, rates: Object.fromEntries(Object.entries(rates).map(([c, r]) => [c, r.trim()])) })));
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setMessage(null);
    setRates({});
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.revalue.title}</h2>
      <p className="hint-text">{m.revalue.help}</p>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-month`}>{m.revalue.month}</label>
        <div className="input-row">
          <input id={`${id}-month`} type="month" required max={latest} value={month} onChange={(e) => setMonth(e.target.value)} />
        </div>
      </div>
      {currencies.map((c) => (
        <div key={c} className="field">
          <label htmlFor={`${id}-${c}`}>{format(m.revalue.rate, { currency: c })}</label>
          <div className="input-row">
            <input id={`${id}-${c}`} inputMode="decimal" required value={rates[c] ?? ''} onChange={(e) => setRates({ ...rates, [c]: e.target.value })} placeholder="60.25" />
          </div>
        </div>
      ))}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.revalue.busy : m.revalue.submit}
      </button>
    </form>
  );
}
