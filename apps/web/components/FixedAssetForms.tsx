'use client';

import { DEPRECIATION_METHODS, type DepreciationMethod, type Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { type AssetDetail, monthLabel, type RunResult } from '@/lib/fixed-assets';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, minorToInput, parseAmountToMinor } from '@/lib/money';

type M = Messages['fixedAssets'];
type Failure = { code?: string; details?: { minimumMonths?: number; through?: string } };

async function send(res: Promise<Response>): Promise<{ ok: true; data: unknown } | { ok: false; error: Failure }> {
  const r = await res.catch(() => null);
  if (r?.ok) return { ok: true, data: await r.json() };
  return { ok: false, error: ((await r?.json().catch(() => null)) as { error?: Failure } | null)?.error ?? {} };
}

const json = (body: unknown, key?: string): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
  credentials: 'same-origin',
  body: JSON.stringify(body),
});

/** Each refusal in the reader's words, with the month or minimum it names. */
function errorText(e: Failure, m: M, locale: Locale): string {
  const code = (e.code && e.code in m.errors ? e.code : 'generic') as keyof M['errors'];
  return format(m.errors[code], {
    months: String(e.details?.minimumMonths ?? ''),
    month: e.details?.through ? monthLabel(e.details.through, locale) : '',
  });
}

/** FR-270: an asset into the register — what it is, where, what it cost, what paid, and its depreciation policy. */
export function NewAssetForm({ spaceId, funding, currency, locale, today, m, names }: { spaceId: string; funding: LedgerAccount[]; currency: string; locale: Locale; today: string; m: M; names: Messages['accountNames'] }) {
  const router = useRouter();
  const id = useId();
  const [form, setForm] = useState({ name: '', location: '', acquiredOn: today, cost: '', fundingAccountId: funding.find((a) => a.moneyKind === 'bank')?.id ?? funding[0]?.id ?? '', method: 'straight_line' as DepreciationMethod, life: '60', residual: '0' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const costMinor = parseAmountToMinor(form.cost, locale, currency);
    const residualMinor = parseAmountToMinor(form.residual || '0', locale, currency);
    if (!costMinor || costMinor === '0' || residualMinor === null) return setError(m.form.amountInvalid);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await send(
      fetch(
        `/v1/spaces/${spaceId}/fixed-assets`,
        json(
          {
            name: form.name,
            ...(form.location.trim() ? { location: form.location } : {}),
            acquiredOn: form.acquiredOn,
            costMinor,
            fundingAccountId: form.fundingAccountId,
            method: form.method,
            usefulLifeMonths: Number(form.life),
            residualMinor,
          },
          key.current,
        ),
      ),
    );
    setBusy(false);
    if (!res.ok) return setError(errorText(res.error, m, locale));
    key.current = null;
    setForm({ ...form, name: '', location: '', cost: '', residual: '0' });
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.form.title}</h2>
      {error && (
        <div role="alert" className="notice notice-error">
          {error}
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-name`}>{m.form.name}</label>
        <div className="input-row">
          <input id={`${id}-name`} required maxLength={120} value={form.name} onChange={set('name')} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-location`}>{m.form.location}</label>
        <div className="input-row">
          <input id={`${id}-location`} maxLength={120} value={form.location} onChange={set('location')} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-date`}>{m.form.acquiredOn}</label>
        <div className="input-row">
          <input id={`${id}-date`} type="date" required max={today} value={form.acquiredOn} onChange={set('acquiredOn')} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-cost`}>{m.form.cost}</label>
        <div className="input-row">
          <input id={`${id}-cost`} inputMode="decimal" required value={form.cost} onChange={set('cost')} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-funding`}>{m.form.funding}</label>
        <div className="input-row">
          <select id={`${id}-funding`} value={form.fundingAccountId} onChange={set('fundingAccountId')}>
            {funding.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)}
              </option>
            ))}
          </select>
        </div>
        <span className="hint-text">{m.form.fundingHelp}</span>
      </div>
      <div className="field">
        <label htmlFor={`${id}-method`}>{m.form.method}</label>
        <div className="input-row">
          <select id={`${id}-method`} value={form.method} onChange={set('method')}>
            {DEPRECIATION_METHODS.map((x) => (
              <option key={x} value={x}>
                {m.methods[x]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-life`}>{m.form.life}</label>
        <div className="input-row">
          <input id={`${id}-life`} type="number" min={1} max={1200} required value={form.life} onChange={set('life')} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-residual`}>{m.form.residual}</label>
        <div className="input-row">
          <input id={`${id}-residual`} inputMode="decimal" value={form.residual} onChange={set('residual')} />
        </div>
        <span className="hint-text">{m.form.residualHelp}</span>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy || !form.fundingAccountId}>
        {busy ? m.form.busy : m.form.submit}
      </button>
    </form>
  );
}

/** FR-271: every month not yet posted, through a month that has ended — one entry per asset per month. */
export function RunDepreciation({ spaceId, latest, currency, locale, m }: { spaceId: string; latest: string; currency: string; locale: Locale; m: M }) {
  const router = useRouter();
  const id = useId();
  const [through, setThrough] = useState(latest);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/fixed-assets/depreciation`, json({ through })));
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.error, m, locale) });
    const run = (res.data as { run: RunResult }).run;
    const parts = [run.posted.length ? format(m.run.done, { count: String(run.posted.length), amount: formatMinor(run.totalMinor, currency, locale) }) : m.run.nothing];
    if (run.refused.length) parts.push(format(m.run.refused, { count: String(run.refused.length), month: monthLabel(run.refused[0]!.period, locale) }));
    setMessage({ ok: run.refused.length === 0, text: parts.join(' ') });
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.run.title}</h2>
      <p className="hint-text">{m.run.help}</p>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={`${id}-through`}>{m.run.through}</label>
        <div className="input-row">
          <input id={`${id}-through`} type="month" required max={latest} value={through} onChange={(e) => setThrough(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.run.busy : m.run.submit}
      </button>
    </form>
  );
}

/** FR-272: a new version of the policy, from the first month not yet posted. */
export function PolicyChangeForm({ spaceId, asset, currency, locale, m }: { spaceId: string; asset: AssetDetail; currency: string; locale: Locale; m: M }) {
  const router = useRouter();
  const id = useId();
  const [method, setMethod] = useState<DepreciationMethod>(asset.policy.method);
  const [life, setLife] = useState(String(asset.policy.usefulLifeMonths));
  const [residual, setResidual] = useState(minorToInput(asset.policy.residualMinor, locale, currency));
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const from = asset.nextPeriod ?? asset.schedule.rows.at(-1)?.period ?? asset.acquiredOn.slice(0, 7);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const residualMinor = parseAmountToMinor(residual || '0', locale, currency);
    if (residualMinor === null) return setError(m.form.amountInvalid);
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/fixed-assets/${asset.id}/policy`, json({ method, usefulLifeMonths: Number(life), residualMinor, reason })));
    setBusy(false);
    if (!res.ok) return setError(errorText(res.error, m, locale));
    setReason('');
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.change.title}</h2>
      <p className="hint-text">{format(m.change.help, { month: monthLabel(from, locale) })}</p>
      {error && (
        <div role="alert" className="notice notice-error">
          {error}
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-method`}>{m.form.method}</label>
        <div className="input-row">
          <select id={`${id}-method`} value={method} onChange={(e) => setMethod(e.target.value as DepreciationMethod)}>
            {DEPRECIATION_METHODS.map((x) => (
              <option key={x} value={x}>
                {m.methods[x]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-life`}>{m.form.life}</label>
        <div className="input-row">
          <input id={`${id}-life`} type="number" min={1} max={1200} required value={life} onChange={(e) => setLife(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-residual`}>{m.form.residual}</label>
        <div className="input-row">
          <input id={`${id}-residual`} inputMode="decimal" value={residual} onChange={(e) => setResidual(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-reason`}>{m.change.reason}</label>
        <div className="input-row">
          <input id={`${id}-reason`} required minLength={5} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.change.busy : m.change.submit}
      </button>
    </form>
  );
}

/** FR-274: a judgement, with its basis in the owner's words — UFE records it and never works it out. */
export function ImpairmentForm({ spaceId, asset, currency, locale, today, m }: { spaceId: string; asset: AssetDetail; currency: string; locale: Locale; today: string; m: M }) {
  const router = useRouter();
  const id = useId();
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState('');
  const [basis, setBasis] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    if (!amountMinor || amountMinor === '0') return setError(m.form.amountInvalid);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/fixed-assets/${asset.id}/impairments`, json({ impairedOn: date, amountMinor, basis }, key.current)));
    setBusy(false);
    if (!res.ok) return setError(errorText(res.error, m, locale));
    key.current = null;
    setAmount('');
    setBasis('');
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.impair.title}</h2>
      <p className="hint-text">{m.impair.help}</p>
      {error && (
        <div role="alert" className="notice notice-error">
          {error}
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-date`}>{m.impair.date}</label>
        <div className="input-row">
          <input id={`${id}-date`} type="date" required min={asset.acquiredOn} max={today} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-amount`}>{m.impair.amount}</label>
        <div className="input-row">
          <input id={`${id}-amount`} inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-basis`}>{m.impair.basis}</label>
        <div className="input-row">
          <textarea id={`${id}-basis`} required minLength={10} maxLength={1000} rows={3} value={basis} onChange={(e) => setBasis(e.target.value)} />
        </div>
        <span className="hint-text">{m.impair.basisHelp}</span>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.impair.busy : m.impair.submit}
      </button>
    </form>
  );
}

/** FR-273: the asset leaves the books against what it brought in; the gain or loss is said as one. */
export function DisposalForm({ spaceId, asset, money, currency, locale, today, m, names }: { spaceId: string; asset: AssetDetail; money: LedgerAccount[]; currency: string; locale: Locale; today: string; m: M; names: Messages['accountNames'] }) {
  const router = useRouter();
  const id = useId();
  const [date, setDate] = useState(today);
  const [proceeds, setProceeds] = useState('0');
  const [account, setAccount] = useState(money.find((a) => a.moneyKind === 'bank')?.id ?? money[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const proceedsMinor = parseAmountToMinor(proceeds || '0', locale, currency);
    if (proceedsMinor === null) return setError(m.form.amountInvalid);
    setBusy(true);
    const res = await send(
      fetch(`/v1/spaces/${spaceId}/fixed-assets/${asset.id}/disposal`, json({ disposedOn: date, proceedsMinor, ...(proceedsMinor !== '0' ? { proceedsAccountId: account } : {}) })),
    );
    setBusy(false);
    if (!res.ok) return setError(errorText(res.error, m, locale));
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.dispose.title}</h2>
      <p className="hint-text">{m.dispose.help}</p>
      {error && (
        <div role="alert" className="notice notice-error">
          {error}
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-date`}>{m.dispose.date}</label>
        <div className="input-row">
          <input id={`${id}-date`} type="date" required min={asset.acquiredOn} max={today} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-proceeds`}>{m.dispose.proceeds}</label>
        <div className="input-row">
          <input id={`${id}-proceeds`} inputMode="decimal" value={proceeds} onChange={(e) => setProceeds(e.target.value)} />
        </div>
        <span className="hint-text">{m.dispose.proceedsHelp}</span>
      </div>
      <div className="field">
        <label htmlFor={`${id}-account`}>{m.dispose.account}</label>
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
      <button type="submit" className="btn btn-ghost" disabled={busy}>
        {busy ? m.dispose.busy : m.dispose.submit}
      </button>
    </form>
  );
}
