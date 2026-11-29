'use client';

import { cleanTaxId, type Locale, type PayFrequency } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { parseAmountToMinor } from '@/lib/money';

type M = Messages['payroll'];

async function errorCode(res: Response | null): Promise<{ code?: string; details?: Record<string, unknown> }> {
  return ((await res?.json().catch(() => null)) as { error?: { code?: string; details?: Record<string, unknown> } } | null)?.error ?? {};
}

/** E20 / FR-217: an employee, with the pay terms that start the day they did. */
export function EmployeeForm({ spaceId, today, locale, m }: { spaceId: string; today: string; locale: Locale; m: M }) {
  const router = useRouter();
  const f = m.employeeForm;
  const ids = { name: useId(), taxId: useId(), started: useId(), salary: useId(), frequency: useId() };
  const [name, setName] = useState('');
  const [taxId, setTaxId] = useState('');
  const [started, setStarted] = useState(today);
  const [salary, setSalary] = useState('');
  const [frequency, setFrequency] = useState<PayFrequency>('monthly');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!name.trim()) return setMessage({ ok: false, text: f.errors.name });
    const salaryMinor = parseAmountToMinor(salary, locale, 'DOP');
    if (!salaryMinor) return setMessage({ ok: false, text: f.errors.salary });
    const cedula = taxId.trim() ? cleanTaxId(taxId) : undefined;
    if (cedula === null || (cedula && cedula.length !== 11)) return setMessage({ ok: false, text: f.errors.taxId });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/employees`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ name: name.trim(), startedOn: started, monthlySalaryMinor: salaryMinor, frequency, ...(cedula ? { taxId: cedula } : {}) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setMessage({ ok: true, text: format(f.saved, { name: name.trim() }) });
      setName('');
      setTaxId('');
      setSalary('');
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    key.current = null;
    const { code } = await errorCode(res);
    setMessage({ ok: false, text: (code && f.errors[code as keyof typeof f.errors]) || f.errors.generic });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="employee-form-title">
      <h2 id="employee-form-title">{f.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={ids.name}>{f.name}</label>
        <div className="input-row">
          <input id={ids.name} maxLength={120} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.taxId}>{f.taxId}</label>
          <div className="input-row">
            <input id={ids.taxId} inputMode="numeric" autoComplete="off" value={taxId} onChange={(e) => setTaxId(e.target.value)} placeholder="001-0000000-0" />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.started}>{f.startedOn}</label>
          <div className="input-row">
            <input id={ids.started} type="date" value={started} onChange={(e) => setStarted(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.salary}>{f.salary}</label>
          <div className="input-row">
            <input id={ids.salary} inputMode="decimal" className="num" autoComplete="off" value={salary} onChange={(e) => setSalary(e.target.value)} placeholder="35,000.00" />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.frequency}>{f.frequency}</label>
          <div className="input-row">
            <select id={ids.frequency} value={frequency} onChange={(e) => setFrequency(e.target.value as PayFrequency)}>
              <option value="monthly">{m.frequencies.monthly}</option>
              <option value="twice_monthly">{m.frequencies.twice_monthly}</option>
            </select>
          </div>
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {f.submit}
      </button>
    </form>
  );
}

/** E20 / US-097: work out a payroll — a month, or one of its quincenas — as a draft to look over. */
export function PayrollRunForm({ spaceId, today, m }: { spaceId: string; today: string; m: M }) {
  const router = useRouter();
  const f = m.runForm;
  const ids = { period: useId(), frequency: useId(), part: useId(), payDate: useId() };
  const [period, setPeriod] = useState(today.slice(0, 7));
  const [frequency, setFrequency] = useState<PayFrequency>('monthly');
  const [part, setPart] = useState<1 | 2>(Number(today.slice(8, 10)) <= 15 ? 1 : 2);
  const [payDate, setPayDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/payroll-runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ period, frequency, payDate, ...(frequency === 'twice_monthly' ? { part } : {}) }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) return router.refresh();
    if (res?.status === 401) return router.replace('/entrar');
    const { code, details } = await errorCode(res);
    const text = code && f.errors[code as keyof typeof f.errors];
    setError(text ? format(text, { title: String(details?.title ?? ''), version: String(details?.version ?? '') }) : f.errors.generic);
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="run-form-title">
      <h2 id="run-form-title">{f.title}</h2>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.period}>{f.period}</label>
          <div className="input-row">
            <input id={ids.period} type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.payDate}>{f.payDate}</label>
          <div className="input-row">
            <input id={ids.payDate} type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.frequency}>{f.frequency}</label>
          <div className="input-row">
            <select id={ids.frequency} value={frequency} onChange={(e) => setFrequency(e.target.value as PayFrequency)}>
              <option value="monthly">{m.frequencies.monthly}</option>
              <option value="twice_monthly">{m.frequencies.twice_monthly}</option>
            </select>
          </div>
        </div>
        {frequency === 'twice_monthly' && (
          <div className="field">
            <label htmlFor={ids.part}>{f.part}</label>
            <div className="input-row">
              <select id={ids.part} value={part} onChange={(e) => setPart(Number(e.target.value) as 1 | 2)}>
                <option value={1}>{f.parts['1']}</option>
                <option value={2}>{f.parts['2']}</option>
              </select>
            </div>
          </div>
        )}
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {f.submit}
      </button>
    </form>
  );
}

/** Post a draft run, or discard it to work it out again. */
export function RunActions({ spaceId, runId, m }: { spaceId: string; runId: string; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState<'finalise' | 'discard' | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function act(what: 'finalise' | 'discard') {
    setBusy(what);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/payroll-runs/${runId}/${what}`, { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    setBusy(null);
    if (res?.ok) return router.refresh();
    if (res?.status === 401) return router.replace('/entrar');
    const { code, details } = await errorCode(res);
    const figure = (details?.differences as { figure: string }[] | undefined)?.map((d) => d.figure).join(', ') ?? '';
    setError(code === 'payroll_mismatch' ? format(m.errors.payroll_mismatch, { figure }) : m.errors.generic);
  }
  return (
    <div className="stack">
      <p className="hint-text">{m.finaliseHelp}</p>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <div className="settle-actions">
        <button type="button" className="btn btn-primary btn-small" onClick={() => act('finalise')} disabled={busy !== null}>
          {busy === 'finalise' ? m.finalising : m.finalise}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => act('discard')} disabled={busy !== null}>
          {m.discard}
        </button>
      </div>
    </div>
  );
}

/** FR-217: a raise or a new schedule from a date, and an employee's last day — each recorded, never an edit. */
export function EmployeeControls({ spaceId, employeeId, name, today, locale, m }: { spaceId: string; employeeId: string; name: string; today: string; locale: Locale; m: M }) {
  const router = useRouter();
  const ids = { from: useId(), salary: useId(), frequency: useId(), date: useId() };
  const [open, setOpen] = useState<'raise' | 'leave' | null>(null);
  const [from, setFrom] = useState(today);
  const [salary, setSalary] = useState('');
  const [frequency, setFrequency] = useState<PayFrequency>('monthly');
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(path: string, body: Record<string, unknown>, errors: Record<string, string>) {
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/employees/${employeeId}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setOpen(null);
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    const { code } = await errorCode(res);
    setError((code && errors[code]) || errors.generic!);
  }

  if (open === null) {
    return (
      <span className="settle-actions">
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen('raise')}>
          {m.raise.open}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen('leave')}>
          {m.leave.open}
        </button>
      </span>
    );
  }
  const errorBox = error && (
    <p className="notice notice-error" role="alert">
      {error}
    </p>
  );
  if (open === 'raise') {
    return (
      <form
        className="stack edit-record"
        noValidate
        aria-label={format(m.raise.title, { name })}
        onSubmit={(e) => {
          e.preventDefault();
          const salaryMinor = parseAmountToMinor(salary, locale, 'DOP');
          if (!salaryMinor) return setError(m.raise.errors.salary);
          void send('terms', { effectiveFrom: from, monthlySalaryMinor: salaryMinor, frequency }, m.raise.errors);
        }}
      >
        <p className="person-name">{format(m.raise.title, { name })}</p>
        <div className="field-row">
          <div className="field">
            <label htmlFor={ids.from}>{m.raise.from}</label>
            <div className="input-row">
              <input id={ids.from} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={ids.salary}>{m.raise.salary}</label>
            <div className="input-row">
              <input id={ids.salary} inputMode="decimal" className="num" autoComplete="off" value={salary} onChange={(e) => setSalary(e.target.value)} />
            </div>
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.frequency}>{m.raise.frequency}</label>
          <div className="input-row">
            <select id={ids.frequency} value={frequency} onChange={(e) => setFrequency(e.target.value as PayFrequency)}>
              <option value="monthly">{m.frequencies.monthly}</option>
              <option value="twice_monthly">{m.frequencies.twice_monthly}</option>
            </select>
          </div>
        </div>
        {errorBox}
        <div className="settle-actions">
          <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
            {m.raise.save}
          </button>
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(null)} disabled={busy}>
            {m.raise.cancel}
          </button>
        </div>
      </form>
    );
  }
  return (
    <form
      className="stack edit-record"
      noValidate
      aria-label={format(m.leave.title, { name })}
      onSubmit={(e) => {
        e.preventDefault();
        void send('end', { endedOn: date }, m.leave.errors);
      }}
    >
      <p className="person-name">{format(m.leave.title, { name })}</p>
      <div className="field">
        <label htmlFor={ids.date}>{m.leave.date}</label>
        <div className="input-row">
          <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      {errorBox}
      <div className="settle-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {m.leave.save}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(null)} disabled={busy}>
          {m.raise.cancel}
        </button>
      </div>
    </form>
  );
}

/** FR-210: work a payslip out again under today's versions, as a linked record. */
export function RecomputeButton({ spaceId, payslipId, m }: { spaceId: string; payslipId: string; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/payroll-payslips/${payslipId}/recompute`, { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    setBusy(false);
    if (res?.ok) return router.refresh();
    if (res?.status === 401) return router.replace('/entrar');
    setError(m.slipPage.errors.generic);
  }
  return (
    <div className="stack">
      <p className="hint-text">{m.slipPage.recomputeHelp}</p>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn btn-primary btn-small" onClick={go} disabled={busy}>
        {busy ? m.slipPage.recomputing : m.slipPage.recompute}
      </button>
    </div>
  );
}

/**
 * E20 / US-100: record a month's TSS payment, and — apart from it — the TSS's confirmation. A confirmation
 * for a month already confirmed is kept as a conflict and moves nothing (FR-218, AC-20.5).
 */
export function ContributionActions({
  spaceId,
  period,
  status,
  accounts,
  today,
  locale,
  m,
}: {
  spaceId: string;
  period: string;
  status: 'owed' | 'unconfirmed' | 'confirmed';
  accounts: { id: string; label: string }[];
  today: string;
  locale: Locale;
  m: M;
}) {
  const router = useRouter();
  const c = m.contributions;
  const ids = { account: useId(), paidOn: useId(), reference: useId(), amount: useId(), confirmedOn: useId() };
  const [open, setOpen] = useState<'pay' | 'confirm' | null>(null);
  const [account, setAccount] = useState(accounts[0]?.id ?? '');
  const [paidOn, setPaidOn] = useState(today);
  const [reference, setReference] = useState('');
  const [amount, setAmount] = useState('');
  const [confirmedOn, setConfirmedOn] = useState(today);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function send(what: 'pay' | 'confirm', body: Record<string, unknown>) {
    setBusy(true);
    setMessage(null);
    if (what === 'confirm') key.current ??= crypto.randomUUID();
    const res = await fetch(`/v1/spaces/${spaceId}/payroll-contributions/${period}/${what}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(what === 'confirm' ? { 'idempotency-key': key.current! } : {}) },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      const outcome = what === 'confirm' ? ((await res.json().catch(() => null)) as { outcome?: string } | null)?.outcome : null;
      setOpen(null);
      setReference('');
      setAmount('');
      if (outcome === 'conflict') setMessage({ ok: false, text: c.conflictSaved });
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    key.current = null;
    const { code } = await errorCode(res);
    setMessage({ ok: false, text: (code && c.errors[code as keyof typeof c.errors]) || m.errors.generic });
  }

  const note = message && (
    <p className={`notice ${message.ok ? 'notice-success' : 'notice-error'}`} role={message.ok ? 'status' : 'alert'}>
      {message.text}
    </p>
  );
  const accountField = (
    <div className="field">
      <label htmlFor={ids.account}>{c.account}</label>
      <div className="input-row">
        <select id={ids.account} value={account} onChange={(e) => setAccount(e.target.value)}>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
  const buttons = (
    <div className="settle-actions">
      <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
        {busy ? c.saving : c.save}
      </button>
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(null)} disabled={busy}>
        {c.cancel}
      </button>
    </div>
  );

  if (open === 'pay') {
    return (
      <form
        className="stack edit-record"
        noValidate
        aria-label={c.pay}
        onSubmit={(e) => {
          e.preventDefault();
          void send('pay', { accountId: account, paidOn });
        }}
      >
        <div className="field-row">
          {accountField}
          <div className="field">
            <label htmlFor={ids.paidOn}>{c.paidOn}</label>
            <div className="input-row">
              <input id={ids.paidOn} type="date" value={paidOn} max={today} onChange={(e) => setPaidOn(e.target.value)} />
            </div>
          </div>
        </div>
        {note}
        {buttons}
      </form>
    );
  }
  if (open === 'confirm') {
    return (
      <form
        className="stack edit-record"
        noValidate
        aria-label={c.confirm}
        onSubmit={(e) => {
          e.preventDefault();
          const amountMinor = parseAmountToMinor(amount, locale, 'DOP');
          if (!amountMinor) return setMessage({ ok: false, text: c.errors.amount });
          void send('confirm', { reference: reference.trim(), amountMinor, confirmedOn, ...(status === 'owed' ? { accountId: account, paidOn: confirmedOn } : {}) });
        }}
      >
        <div className="field-row">
          <div className="field">
            <label htmlFor={ids.reference}>{c.reference}</label>
            <div className="input-row">
              <input id={ids.reference} autoComplete="off" maxLength={80} value={reference} onChange={(e) => setReference(e.target.value)} required />
            </div>
          </div>
          <div className="field">
            <label htmlFor={ids.amount}>{c.amount}</label>
            <div className="input-row">
              <input id={ids.amount} inputMode="decimal" className="num" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.confirmedOn}>{c.confirmedOn}</label>
          <div className="input-row">
            <input id={ids.confirmedOn} type="date" value={confirmedOn} max={today} onChange={(e) => setConfirmedOn(e.target.value)} />
          </div>
        </div>
        {status === 'owed' && (
          <>
            <p className="hint-text">{c.unpaidHint}</p>
            {accountField}
          </>
        )}
        {note}
        {buttons}
      </form>
    );
  }
  const canPay = accounts.length > 0;
  return (
    <div className="stack">
      {note}
      {!canPay && status === 'owed' && <p className="hint-text">{c.noAccounts}</p>}
      <span className="settle-actions">
        {status === 'owed' && canPay && (
          <button type="button" className="btn btn-primary btn-small" onClick={() => setOpen('pay')}>
            {c.pay}
          </button>
        )}
        {(status !== 'owed' || canPay) && (
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={() => {
              setAmount('');
              setOpen('confirm');
            }}
          >
            {c.confirm}
          </button>
        )}
      </span>
    </div>
  );
}
