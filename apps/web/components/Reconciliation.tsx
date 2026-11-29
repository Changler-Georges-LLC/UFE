'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { minorToInput, parseAmountToMinor } from '@/lib/money';
import { type ImportView, type ReconciliationView, type StatementLineView, VARIANCE_REASONS, type VarianceReason } from '@/lib/reconciliation';

type M = Messages['reconciliation'];
type ErrorBody = { error?: { code?: string } } | null;

async function send(url: string, body: unknown, key?: string) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  }).catch(() => null);
}

async function errorCode(res: Response | null): Promise<string | undefined> {
  return ((await res?.json().catch(() => null)) as ErrorBody)?.error?.code;
}

/** A signed amount typed by the owner: "-1,250.00" is money out. Zero is allowed; nothing else that does not parse. */
function signedMinor(text: string, locale: Locale, currency: string): string | null {
  const t = text.trim();
  if (/^-?0+([.,]0*)?$/.test(t)) return '0';
  const negative = t.startsWith('-');
  const minor = parseAmountToMinor(negative ? t.slice(1) : t, locale, currency);
  return minor === null ? null : negative ? `-${minor}` : minor;
}

/** US-050 / FR-100, FR-101: a bank statement, from a file or pasted. It posts nothing. */
export function StatementImportForm({ spaceId, accountId, m }: { spaceId: string; accountId: string; m: M['import'] }) {
  const router = useRouter();
  const ids = { file: useId(), paste: useId() };
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!csv.trim()) return setMessage({ ok: false, text: m.errors.empty });
    setBusy(true);
    const res = await send(`/v1/spaces/${spaceId}/statement-imports`, { accountId, csv, ...(fileName ? { fileName } : {}) });
    setBusy(false);
    if (res?.ok) {
      const { import: imp } = (await res.json()) as { import: ImportView };
      setMessage({ ok: true, text: format(m.result, { fresh: String(imp.newCount), already: String(imp.alreadyRecordedCount), unreadable: String(imp.unreadable.length) }) });
      setCsv('');
      setFileName(null);
      return router.refresh();
    }
    const code = await errorCode(res);
    setMessage({ ok: false, text: (code && m.errors[code as keyof typeof m.errors]) || m.errors.generic });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="import-title">
      <h2 id="import-title">{m.title}</h2>
      <p className="hint-text">{m.help}</p>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={ids.file}>{m.file}</label>
        <input
          id={ids.file}
          type="file"
          accept=".csv,text/csv,text/plain"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            setFileName(file.name);
            setCsv(await file.text());
          }}
        />
      </div>
      <div className="field">
        <label htmlFor={ids.paste}>{m.paste}</label>
        <div className="input-row">
          <textarea id={ids.paste} spellCheck={false} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder="Fecha,Descripción,Monto" />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? m.submitting : m.submit}
      </button>
    </form>
  );
}

/** FR-104: a row the import could not read, entered by hand; it then waits to be confirmed like the rest. */
export function ManualLineForm({
  spaceId,
  accountId,
  today,
  currency,
  locale,
  m,
}: {
  spaceId: string;
  accountId: string;
  today: string;
  currency: string;
  locale: Locale;
  m: M['manual'];
}) {
  const router = useRouter();
  const ids = { direction: useId(), date: useId(), description: useId(), amount: useId() };
  const [open, setOpen] = useState(false);
  const [direction, setDirection] = useState<'in' | 'out'>('out');
  const [date, setDate] = useState(today);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!description.trim()) return setError(m.errors.description);
    const minor = parseAmountToMinor(amount, locale, currency);
    if (!minor) return setError(m.errors.amount);
    setBusy(true);
    const res = await send(`/v1/spaces/${spaceId}/statement-lines`, {
      accountId,
      postedOn: date,
      description: description.trim(),
      amountMinor: direction === 'out' ? `-${minor}` : minor,
    });
    setBusy(false);
    if (res?.ok) {
      setOpen(false);
      setDescription('');
      setAmount('');
      return router.refresh();
    }
    setError(m.errors.generic);
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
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
      <fieldset className="segmented">
        <legend className="visually-hidden">{m.direction}</legend>
        {(['out', 'in'] as const).map((d) => (
          <span key={d}>
            <input id={`${ids.direction}-${d}`} type="radio" name={ids.direction} checked={direction === d} onChange={() => setDirection(d)} />
            <label htmlFor={`${ids.direction}-${d}`}>{m.directions[d]}</label>
          </span>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor={ids.description}>{m.description}</label>
        <div className="input-row">
          <input id={ids.description} maxLength={200} autoComplete="off" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.amount}>{m.amount}</label>
          <div className="input-row">
            <input id={ids.amount} inputMode="decimal" className="num" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>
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

/** FR-100: the owner confirms a bank movement — the proposed match, or a new entry against an account they pick. */
export function StatementLineActions({
  spaceId,
  line,
  counterparts,
  m,
  names,
}: {
  spaceId: string;
  line: StatementLineView;
  /** Accounts a new entry may be recorded against, for money in and money out. */
  counterparts: { in: LedgerAccount[]; out: LedgerAccount[] };
  m: M['lines'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const id = useId();
  const choices = line.amountMinor.startsWith('-') ? counterparts.out : counterparts.in;
  const [open, setOpen] = useState(false);
  const [counter, setCounter] = useState(choices[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(path: string, body: unknown) {
    setError(null);
    setBusy(true);
    const res = await send(`/v1/spaces/${spaceId}/statement-lines/${line.id}/${path}`, body);
    setBusy(false);
    if (res?.ok) {
      setOpen(false);
      return router.refresh();
    }
    const code = await errorCode(res);
    setError((code && m.errors[code as keyof typeof m.errors]) || m.errors.generic);
  }

  if (line.state === 'matched') {
    return (
      <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => act('unmatch', {})}>
        {m.unmatch}
      </button>
    );
  }
  if (line.state === 'recorded') return null;
  return (
    <>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      {line.proposal && !open && (
        <>
          <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => act('confirm', { entryId: line.proposal!.entryId })}>
            {m.match}
          </button>
          {/* US-110: "that is not it" — not proposed again for this counterparty. */}
          <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => act('reject', { entryId: line.proposal!.entryId })}>
            {m.reject}
          </button>
        </>
      )}
      {!open ? (
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
          {m.record}
        </button>
      ) : (
        <form
          className="settle-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void act('confirm', { counterAccountId: counter });
          }}
        >
          <div className="field">
            <label htmlFor={id}>{m.recordAs}</label>
            <div className="input-row">
              <select id={id} value={counter} onChange={(e) => setCounter(e.target.value)}>
                {choices.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountName(a, names)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {busy ? m.working : m.recordSubmit}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
              {m.cancel}
            </button>
          </div>
        </form>
      )}
    </>
  );
}

/** FR-102: the bank's closing balance against the books' for a period; the variance is kept, not smoothed. */
export function ReconcileForm({
  spaceId,
  accountId,
  defaults,
  today,
  currency,
  locale,
  m,
}: {
  spaceId: string;
  accountId: string;
  /** From the last import: its period and the bank's own closing balance, when the file printed one. */
  defaults: { start: string; end: string; closingMinor: string | null };
  today: string;
  currency: string;
  locale: Locale;
  m: M['rec'];
}) {
  const router = useRouter();
  const ids = { start: useId(), end: useId(), closing: useId() };
  const [start, setStart] = useState(defaults.start);
  const [end, setEnd] = useState(defaults.end);
  const c = defaults.closingMinor;
  const [closing, setClosing] = useState(c ? `${c.startsWith('-') ? '-' : ''}${minorToInput(c.replace('-', ''), locale, currency)}` : '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const minor = signedMinor(closing, locale, currency);
    if (minor === null) return setError(m.errors.closing);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await send(`/v1/spaces/${spaceId}/reconciliations`, { accountId, periodStart: start, periodEnd: end, statementClosingMinor: minor }, key.current);
    setBusy(false);
    key.current = null;
    if (res?.ok) return router.refresh();
    const code = await errorCode(res);
    setError((code && m.errors[code as keyof typeof m.errors]) || m.errors.generic);
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="reconcile-title">
      <h2 id="reconcile-title">{m.formTitle}</h2>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.start}>{m.start}</label>
          <div className="input-row">
            <input id={ids.start} type="date" max={end} value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.end}>{m.end}</label>
          <div className="input-row">
            <input id={ids.end} type="date" min={start} max={today} value={end} onChange={(e) => setEnd(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.closing}>{m.closing}</label>
        <div className="input-row">
          <input id={ids.closing} inputMode="decimal" className="num" placeholder="0.00" value={closing} onChange={(e) => setClosing(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? m.submitting : m.submit}
      </button>
    </form>
  );
}

/** Check a reconciliation again after confirming what was missing, or carry its variance with a reason. */
export function ReconciliationActions({ spaceId, rec, m }: { spaceId: string; rec: ReconciliationView; m: M['rec'] }) {
  const router = useRouter();
  const ids = { reason: useId(), note: useId() };
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<VarianceReason>('in_transit');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(path: string, body: unknown) {
    setError(null);
    setBusy(true);
    const res = await send(`/v1/spaces/${spaceId}/reconciliations/${rec.id}/${path}`, body);
    setBusy(false);
    if (res?.ok) {
      setOpen(false);
      return router.refresh();
    }
    const code = await errorCode(res);
    setError((code && m.errors[code as keyof typeof m.errors]) || m.errors.generic);
  }

  return (
    <>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => act('recheck', {})}>
        {m.recheck}
      </button>
      {rec.state === 'unresolved' && !open && (
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
          {m.carry}
        </button>
      )}
      {open && (
        <form
          className="settle-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (reason === 'other' && !note.trim()) return setError(m.errors.note_required);
            void act('carry', { reason, ...(note.trim() ? { note: note.trim() } : {}) });
          }}
        >
          <div className="field-row">
            <div className="field">
              <label htmlFor={ids.reason}>{m.reason}</label>
              <div className="input-row">
                <select id={ids.reason} value={reason} onChange={(e) => setReason(e.target.value as VarianceReason)}>
                  {VARIANCE_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {m.varianceReasons[r]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor={ids.note}>{m.note}</label>
              <div className="input-row">
                <input id={ids.note} maxLength={200} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
            </div>
          </div>
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {m.carrySubmit}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
              {m.cancel}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
