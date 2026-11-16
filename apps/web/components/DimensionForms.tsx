'use client';

import { DIMENSION_KINDS, type DimensionKind, type Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import type { CommitmentView, ValueView } from '@/lib/dimensions';
import type { Messages } from '@/lib/i18n';
import { minorToInput, parseAmountToMinor } from '@/lib/money';

type M = Messages['dimensions'];

async function send(res: Promise<Response>): Promise<{ ok: true } | { ok: false; code?: string }> {
  const r = await res.catch(() => null);
  if (r?.ok) return { ok: true };
  return { ok: false, code: ((await r?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code };
}

const body = (method: string, payload: unknown, key?: string): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
  credentials: 'same-origin',
  body: JSON.stringify(payload),
});

const errorText = (code: string | undefined, m: M) => m.errors[(code && code in m.errors ? code : 'generic') as keyof M['errors']];

function Message({ message }: { message: { ok: boolean; text: string } | null }) {
  return <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>;
}

/** FR-279: a new cost centre or project. */
export function NewValueForm({ spaceId, m }: { spaceId: string; m: M }) {
  const router = useRouter();
  const id = useId();
  const [kind, setKind] = useState<DimensionKind>('cost_centre');
  const [name, setName] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/dimensions`, body('POST', { kind, name })));
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setMessage(null);
    setName('');
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.add.title}</h2>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-kind`}>{m.add.kind}</label>
        <div className="input-row">
          <select id={`${id}-kind`} value={kind} onChange={(e) => setKind(e.target.value as DimensionKind)}>
            {DIMENSION_KINDS.map((k) => (
              <option key={k} value={k}>
                {m.kindOne[k]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-name`}>{m.add.name}</label>
        <div className="input-row">
          <input id={`${id}-name`} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.add.busy : m.add.submit}
      </button>
    </form>
  );
}

/** Archived, never deleted: what it was given stays, and its history still reports. */
export function ArchiveValue({ spaceId, value, m }: { spaceId: string; value: ValueView; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-ghost btn-small"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await send(fetch(`/v1/spaces/${spaceId}/dimensions/${value.id}/archive`, body('POST', { archived: !value.archived })));
        setBusy(false);
        router.refresh();
      }}
    >
      {value.archived ? m.unarchive : m.archive}
    </button>
  );
}

/** FR-279: the value's own budget for the month — a spending limit and an income target. */
export function ValueBudgetForm({
  spaceId,
  valueId,
  month,
  current,
  currency,
  locale,
  m,
}: {
  spaceId: string;
  valueId: string;
  month: string;
  current: { expenseMinor: string; incomeMinor: string } | null;
  currency: string;
  locale: Locale;
  m: M;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [expense, setExpense] = useState(current ? minorToInput(current.expenseMinor, locale, currency) : '');
  const [income, setIncome] = useState(current ? minorToInput(current.incomeMinor, locale, currency) : '');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const expenseMinor = expense.trim() ? parseAmountToMinor(expense, locale, currency) : '0';
    const incomeMinor = income.trim() ? parseAmountToMinor(income, locale, currency) : '0';
    if (expenseMinor === null || incomeMinor === null) return setMessage({ ok: false, text: m.errors.validation_failed });
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/dimensions/${valueId}/budget`, body('PUT', { month, expenseMinor, incomeMinor })));
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setMessage({ ok: true, text: m.budget.saved });
    setOpen(false);
    router.refresh();
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
        {m.budget.title}
      </button>
    );
  }
  return (
    <form className="stack" onSubmit={submit}>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-expense`}>{m.budget.expense}</label>
        <div className="input-row">
          <input id={`${id}-expense`} inputMode="decimal" value={expense} onChange={(e) => setExpense(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-income`}>{m.budget.income}</label>
        <div className="input-row">
          <input id={`${id}-income`} inputMode="decimal" value={income} onChange={(e) => setIncome(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
        {busy ? m.budget.busy : m.budget.submit}
      </button>
    </form>
  );
}

/** FR-280: an order placed or a job agreed — committed against a budget, never a payable. */
export function CommitmentForm({
  spaceId,
  values,
  suppliers,
  currency,
  locale,
  today,
  m,
}: {
  spaceId: string;
  values: ValueView[];
  suppliers: { id: string; name: string }[];
  currency: string;
  locale: Locale;
  today: string;
  m: M;
}) {
  const router = useRouter();
  const id = useId();
  const active = values.filter((v) => !v.archived);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [expectedOn, setExpectedOn] = useState(today);
  const [supplierId, setSupplierId] = useState('');
  const [costCentreId, setCostCentreId] = useState(active.find((v) => v.kind === 'cost_centre')?.id ?? '');
  const [projectId, setProjectId] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    if (!amountMinor || amountMinor === '0') return setMessage({ ok: false, text: m.errors.validation_failed });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await send(
      fetch(
        `/v1/spaces/${spaceId}/commitments`,
        body(
          'POST',
          {
            description,
            amountMinor,
            expectedOn,
            ...(supplierId ? { supplierId } : {}),
            ...(costCentreId ? { costCentreId } : {}),
            ...(projectId ? { projectId } : {}),
          },
          key.current,
        ),
      ),
    );
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    key.current = null;
    setMessage(null);
    setDescription('');
    setAmount('');
    router.refresh();
  }

  const pick = (kind: DimensionKind, value: string, set: (v: string) => void) => (
    <div className="field">
      <label htmlFor={`${id}-${kind}`}>{m.kindOne[kind]}</label>
      <div className="input-row">
        <select id={`${id}-${kind}`} value={value} onChange={(e) => set(e.target.value)}>
          <option value="">{m.none}</option>
          {active
            .filter((v) => v.kind === kind)
            .map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
        </select>
      </div>
    </div>
  );

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.commitments.form.title}</h2>
      <p className="hint-text">{m.commitments.lead}</p>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-description`}>{m.commitments.form.description}</label>
        <div className="input-row">
          <input id={`${id}-description`} required maxLength={160} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-amount`}>{m.commitments.form.amount}</label>
        <div className="input-row">
          <input id={`${id}-amount`} inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-date`}>{m.commitments.form.expectedOn}</label>
        <div className="input-row">
          <input id={`${id}-date`} type="date" required value={expectedOn} onChange={(e) => setExpectedOn(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-supplier`}>{m.commitments.form.supplier}</label>
        <div className="input-row">
          <select id={`${id}-supplier`} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">{m.commitments.form.noSupplier}</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {pick('cost_centre', costCentreId, setCostCentreId)}
      {pick('project', projectId, setProjectId)}
      <button type="submit" className="btn btn-primary" disabled={busy || (!costCentreId && !projectId)}>
        {busy ? m.commitments.form.busy : m.commitments.form.submit}
      </button>
    </form>
  );
}

/** FR-280: the bill came (linked when it is in UFE) or the order was called off — no longer committed. */
export function CloseCommitment({ spaceId, commitment, bills, m }: { spaceId: string; commitment: CommitmentView; bills: { id: string; label: string }[]; m: M }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState<'billed' | 'cancelled' | null>(null);
  const [billId, setBillId] = useState('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!open) return;
    setBusy(true);
    const res = await send(
      fetch(`/v1/spaces/${spaceId}/commitments/${commitment.id}/close`, body('POST', { outcome: open, ...(open === 'billed' && billId ? { billId } : {}), ...(note.trim() ? { note: note.trim() } : {}) })),
    );
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    router.refresh();
  }

  if (!open) {
    return (
      <span className="confirm-actions">
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen('billed')}>
          {m.commitments.billed}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen('cancelled')}>
          {m.commitments.cancel}
        </button>
      </span>
    );
  }
  return (
    <form className="stack" onSubmit={submit}>
      <Message message={message} />
      {open === 'billed' && (
        <div className="field">
          <label htmlFor={`${id}-bill`}>{m.commitments.bill}</label>
          <div className="input-row">
            <select id={`${id}-bill`} value={billId} onChange={(e) => setBillId(e.target.value)}>
              <option value="">{m.commitments.noBill}</option>
              {bills.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-note`}>{m.commitments.note}</label>
        <div className="input-row">
          <input id={`${id}-note`} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
        {busy ? m.commitments.busy : m.commitments.closeSubmit}
      </button>
    </form>
  );
}

/** FR-279: any entry's income and expenses, put in a cost centre and a project — the amounts untouched. */
export function EntryDimensions({
  spaceId,
  entryId,
  values,
  current,
  m,
}: {
  spaceId: string;
  entryId: string;
  values: ValueView[];
  current: { costCentreId: string | null; projectId: string | null };
  m: M;
}) {
  const router = useRouter();
  const id = useId();
  const [costCentreId, setCostCentreId] = useState(current.costCentreId ?? '');
  const [projectId, setProjectId] = useState(current.projectId ?? '');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const res = await send(fetch(`/v1/spaces/${spaceId}/entries/${entryId}/dimensions`, body('PUT', { costCentreId: costCentreId || null, projectId: projectId || null })));
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setMessage({ ok: true, text: m.entry.saved });
    router.refresh();
  }

  const pick = (kind: DimensionKind, value: string, set: (v: string) => void) => (
    <div className="field">
      <label htmlFor={`${id}-${kind}`}>{m.kindOne[kind]}</label>
      <div className="input-row">
        <select id={`${id}-${kind}`} value={value} onChange={(e) => set(e.target.value)}>
          <option value="">{m.none}</option>
          {values
            .filter((v) => v.kind === kind && (!v.archived || v.id === value))
            .map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
        </select>
      </div>
    </div>
  );

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.entry.title}</h2>
      <p className="hint-text">{m.entry.help}</p>
      <Message message={message} />
      {pick('cost_centre', costCentreId, setCostCentreId)}
      {pick('project', projectId, setProjectId)}
      <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
        {busy ? m.entry.busy : m.entry.submit}
      </button>
    </form>
  );
}
