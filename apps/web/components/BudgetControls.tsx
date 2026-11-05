'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import { type BudgetLine, usedPercent } from '@/lib/budgets';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type M = Messages['budget'];

async function saveBudget(spaceId: string, month: string, categoryId: string, body: { amountMinor: string; rollover?: boolean }) {
  const res = await fetch(`/v1/spaces/${spaceId}/budgets/${month}/${categoryId}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  }).catch(() => null);
  return Boolean(res?.ok);
}

/** "0" is a real budget ("nothing for this"), so it parses as zero rather than as missing. */
function parseBudget(input: string, locale: Locale, currency: string): string | null {
  if (/^\s*0+([.,]0*)?\s*$/.test(input)) return '0';
  return parseAmountToMinor(input, locale, currency);
}

/** One category's month: what was spent against what it allows, editable in place. */
export function BudgetRow({
  spaceId,
  month,
  line,
  name,
  currency,
  locale,
  canEdit,
  m,
}: {
  spaceId: string;
  month: string;
  line: BudgetLine;
  name: string;
  currency: string;
  locale: Locale;
  canEdit: boolean;
  m: M['line'];
}) {
  const router = useRouter();
  const ids = { amount: useId(), rollover: useId() };
  const money = (minor: string | bigint) => formatMinor(minor.toString(), currency, locale);
  const plain = (minor: string) => money(minor).replace(/[^\d.,]/g, '');
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(plain(line.budgetMinor));
  const [rollover, setRollover] = useState(line.rollover);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const remaining = BigInt(line.remainingMinor);
  const pct = usedPercent(line.actualMinor, line.availableMinor);

  async function onSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountMinor = parseBudget(amount, locale, currency);
    if (amountMinor === null) return setError(m.errors.amount);
    setBusy(true);
    const ok = await saveBudget(spaceId, month, line.categoryAccountId, { amountMinor, rollover });
    setBusy(false);
    if (!ok) return setError(m.errors.generic);
    setEditing(false);
    router.refresh();
  }

  async function onRemove() {
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/budgets/${month}/${line.categoryAccountId}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(m.errors.generic);
    setEditing(false);
    router.refresh();
  }

  return (
    <li className={`budget-row ${remaining < 0n ? 'is-over' : ''}`}>
      <div className="budget-head">
        <span className="person-name">{name}</span>
        <span className="num">{format(m.of, { actual: money(line.actualMinor), available: money(line.availableMinor) })}</span>
      </div>
      <span
        className="budget-bar"
        role="meter"
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        aria-valuetext={format(m.of, { actual: money(line.actualMinor), available: money(line.availableMinor) })}
      >
        <span style={{ width: `${pct}%` }} />
      </span>
      <div className="budget-foot">
        <span className={remaining < 0n ? 'budget-over' : 'hint-text'}>
          {remaining < 0n ? format(m.over, { amount: money(-remaining) }) : format(m.left, { amount: money(remaining) })}
          {line.carriedInMinor !== '0' && ` · ${format(m.carriedIn, { amount: money(line.carriedInMinor) })}`}
          {line.committedMinor !== '0' && ` · ${format(m.committed, { amount: money(line.committedMinor) })}`}
          {line.rollover && ` · ${m.rolloverOn}`}
        </span>
        {canEdit && !editing && (
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setEditing(true)} aria-label={`${m.edit}: ${name}`}>
            {m.edit}
          </button>
        )}
      </div>
      {editing && (
        <form className="settle-form" onSubmit={onSave} noValidate>
          {error && (
            <div className="notice notice-error" role="alert">
              {error}
            </div>
          )}
          <div className="field">
            <label htmlFor={ids.amount}>
              {m.amount} ({currency === 'DOP' ? 'RD$' : currency})
            </label>
            <div className="input-row">
              <input id={ids.amount} inputMode="decimal" className="num" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
          </div>
          <div className="check-field">
            <input id={ids.rollover} type="checkbox" checked={rollover} onChange={(e) => setRollover(e.target.checked)} />
            <label htmlFor={ids.rollover}>{m.rollover}</label>
          </div>
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {busy ? m.saving : m.save}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setEditing(false)} disabled={busy}>
              {m.cancel}
            </button>
            {line.budgetMinor !== '0' || line.carriedInMinor === '0' ? (
              <button type="button" className="btn btn-ghost btn-small" onClick={onRemove} disabled={busy}>
                {m.remove}
              </button>
            ) : null}
          </div>
        </form>
      )}
    </li>
  );
}

/** Give a category a budget for the month: one picked from the list, or one with spending already. */
export function AddBudget({
  spaceId,
  month,
  categories,
  preset,
  currency,
  locale,
  m,
  names,
}: {
  spaceId: string;
  month: string;
  categories: LedgerAccount[];
  /** A category to start from, e.g. one that has spending but no budget. */
  preset?: { categoryAccountId: string; label: string };
  currency: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { category: useId(), amount: useId() };
  const [open, setOpen] = useState(!preset);
  const [category, setCategory] = useState(preset?.categoryAccountId ?? '');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountMinor = parseBudget(amount, locale, currency);
    if (!category) return setError(m.choose);
    if (amountMinor === null) return setError(m.line.errors.amount);
    setBusy(true);
    const ok = await saveBudget(spaceId, month, category, { amountMinor });
    setBusy(false);
    if (!ok) return setError(m.line.errors.generic);
    setAmount('');
    if (!preset) setCategory('');
    setError(null);
    router.refresh();
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)} aria-label={`${m.setOne}: ${preset!.label}`}>
        {m.setOne}
      </button>
    );
  }

  return (
    <form className={preset ? 'settle-form' : 'add-budget'} onSubmit={onAdd} noValidate>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <div className="field-row">
        {!preset && (
          <div className="field">
            <label htmlFor={ids.category}>{m.category}</label>
            <div className="input-row">
              <select id={ids.category} value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">{m.choose}</option>
                {categories.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountName(a, names)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        <div className="field">
          <label htmlFor={ids.amount}>
            {m.line.amount} ({currency === 'DOP' ? 'RD$' : currency})
          </label>
          <div className="input-row">
            <input id={ids.amount} inputMode="decimal" className="num" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
          </div>
        </div>
      </div>
      <div className="settle-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? m.line.saving : m.add}
        </button>
        {preset && (
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
            {m.line.cancel}
          </button>
        )}
      </div>
    </form>
  );
}

/** Start an empty month from the one before. */
export function CopyBudgets({ spaceId, month, m }: { spaceId: string; month: string; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function copy() {
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/budgets/${month}/copy`, { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setNote(m.line.errors.generic);
    const { copied } = (await res.json()) as { copied: number };
    setNote(copied === 0 ? m.nothingToCopy : format(m.copied, { count: String(copied) }));
    router.refresh();
  }

  return (
    <div className="copy-budgets">
      <button type="button" className="btn btn-ghost" onClick={copy} disabled={busy}>
        {busy ? m.copying : m.copy}
      </button>
      <p role="status" className="hint-text">
        {note}
      </p>
    </div>
  );
}
