'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';
import { allocate, payFromAccounts, RECEIPT_TYPES, receiptProblem, spendCategories, uploadReceipt } from '@/lib/spending';

interface Line {
  key: number;
  category: string;
  amount: string;
}

type Errors = Partial<Record<'total' | 'paidFrom' | 'category' | 'lines', string>>;

/**
 * US-020: a purchase with what it was for. One category, or a split — equally (largest-remainder,
 * previewed exactly as it will be saved) or by amounts that must reach the total. The receipt is
 * uploaded once the purchase exists.
 */
export function SpendForm({
  spaceId,
  currency,
  accounts,
  today,
  locale,
  m,
  names,
}: {
  spaceId: string;
  currency: string;
  accounts: LedgerAccount[];
  today: string;
  locale: Locale;
  m: Messages['spending']['form'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = {
    payee: useId(),
    date: useId(),
    total: useId(),
    paidFrom: useId(),
    one: useId(),
    split: useId(),
    equal: useId(),
    byAmount: useId(),
    category: useId(),
    lines: useId(),
    receipt: useId(),
    note: useId(),
  };
  const categories = spendCategories(accounts);
  const payers = payFromAccounts(accounts);
  const nextKey = useRef(2);
  const fileInput = useRef<HTMLInputElement>(null);
  const [payee, setPayee] = useState('');
  const [date, setDate] = useState(today);
  const [total, setTotal] = useState('');
  const [paidFrom, setPaidFrom] = useState(payers.find((a) => a.moneyKind === 'bank')?.id ?? payers[0]?.id ?? '');
  const [splitting, setSplitting] = useState(false);
  const [byAmount, setByAmount] = useState(false);
  const [category, setCategory] = useState('');
  const [lines, setLines] = useState<Line[]>([
    { key: 0, category: '', amount: '' },
    { key: 1, category: '', amount: '' },
  ]);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ text: string; warn: boolean } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const key = useRef<string | null>(null);

  const money = (minor: bigint | string) => formatMinor(minor.toString(), currency, locale);
  const totalMinor = parseAmountToMinor(total, locale, currency);
  const equalParts = totalMinor && splitting && !byAmount ? allocate(BigInt(totalMinor), lines.map(() => 1n)) : null;
  const assigned = lines.reduce((s, l) => s + BigInt(parseAmountToMinor(l.amount, locale, currency) ?? '0'), 0n);
  const remaining = totalMinor ? BigInt(totalMinor) - assigned : null;

  const update = (k: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...patch } : l)));

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSaved(null);
    const next: Errors = {};
    if (!totalMinor) next.total = m.errors.total;
    if (!paidFrom) next.paidFrom = m.errors.paidFrom;
    let body: { categoryAccountId: string; amountMinor?: string; weight?: number }[] = [];
    if (!splitting) {
      if (!category) next.category = m.errors.category;
      else body = [{ categoryAccountId: category, weight: 1 }];
    } else {
      const chosen = lines.map((l) => l.category);
      if (chosen.some((c) => !c)) next.lines = m.errors.category;
      else if (new Set(chosen).size !== chosen.length) next.lines = m.errors.duplicate;
      else if (byAmount) {
        const amounts = lines.map((l) => parseAmountToMinor(l.amount, locale, currency));
        if (amounts.some((a) => !a)) next.lines = m.errors.lineAmount;
        else if (remaining !== 0n) next.lines = m.errors.mismatch;
        else body = lines.map((l, i) => ({ categoryAccountId: l.category, amountMinor: amounts[i]! }));
      } else {
        body = lines.map((l) => ({ categoryAccountId: l.category, weight: 1 }));
      }
    }
    const problem = file ? receiptProblem(file) : null;
    if (problem) {
      setFormError(problem === 'size' ? m.errors.receiptSize : m.errors.receiptType);
      return;
    }
    setErrors(next);
    if (Object.keys(next).length > 0 || !totalMinor) return;

    key.current ??= crypto.randomUUID();
    setSubmitting(true);
    const res = await fetch(`/v1/spaces/${spaceId}/spending`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        ...(payee.trim() ? { payee: payee.trim() } : {}),
        spentOn: date,
        paymentAccountId: paidFrom,
        totalMinor,
        lines: body,
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    }).catch(() => null);
    if (!res?.ok) {
      setSubmitting(false);
      if (res?.status === 401) return router.replace('/entrar');
      const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
      setFormError(code === 'split_mismatch' ? m.errors.mismatch : code === 'duplicate_category' ? m.errors.duplicate : m.errors.generic);
      return;
    }
    key.current = null;
    const { spend } = (await res.json()) as { spend: { id: string } };
    const receiptOk = file ? (await uploadReceipt(spaceId, spend.id, file)) === 'ok' : true;
    setSubmitting(false);
    setSaved({ text: receiptOk ? format(m.saved, { amount: money(totalMinor) }) : m.savedNoReceipt, warn: !receiptOk });
    setPayee('');
    setTotal('');
    setNote('');
    setFile(null);
    if (fileInput.current) fileInput.current.value = '';
    setLines((ls) => ls.map((l) => ({ ...l, amount: '' })));
    router.refresh();
  }

  const categorySelect = (id: string, value: string, onChange: (v: string) => void, label: string, hideLabel = false) => (
    <div className="field">
      <label htmlFor={id} className={hideLabel ? 'visually-hidden' : undefined}>
        {label}
      </label>
      <div className="input-row">
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{m.chooseCategory}</option>
          {categories.map((a) => (
            <option key={a.id} value={a.id}>
              {accountName(a, names)}
            </option>
          ))}
        </select>
      </div>
    </div>
  );

  return (
    <form className="card wide-card" onSubmit={onSubmit} noValidate aria-labelledby="spend-title">
      <h2 id="spend-title">{m.title}</h2>
      <div role="status">{saved && <div className={`notice ${saved.warn ? 'notice-info' : 'notice-ok'}`}>{saved.text}</div>}</div>
      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}

      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.payee}>{m.payee}</label>
          <div className="input-row">
            <input id={ids.payee} maxLength={120} autoComplete="off" value={payee} onChange={(e) => setPayee(e.target.value)} placeholder={m.payeeHint} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.spentOn}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.total}>
            {m.total} ({currency === 'DOP' ? 'RD$' : currency})
          </label>
          <div className="input-row" data-invalid={Boolean(errors.total)}>
            <input
              id={ids.total}
              inputMode="decimal"
              autoComplete="off"
              className="num"
              value={total}
              onChange={(e) => setTotal(e.target.value)}
              placeholder="0.00"
              aria-invalid={Boolean(errors.total)}
            />
          </div>
          {errors.total && <span className="error">{errors.total}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.paidFrom}>{m.paidFrom}</label>
          <div className="input-row" data-invalid={Boolean(errors.paidFrom)}>
            <select id={ids.paidFrom} value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)}>
              <option value="">{m.choose}</option>
              {payers.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a, names)}
                </option>
              ))}
            </select>
          </div>
          {errors.paidFrom && <span className="error">{errors.paidFrom}</span>}
        </div>
      </div>

      <fieldset className="segmented">
        <legend className="visually-hidden">{m.category}</legend>
        <input id={ids.one} type="radio" name="spend-mode" checked={!splitting} onChange={() => setSplitting(false)} />
        <label htmlFor={ids.one}>{m.one}</label>
        <input id={ids.split} type="radio" name="spend-mode" checked={splitting} onChange={() => setSplitting(true)} />
        <label htmlFor={ids.split}>{m.split}</label>
      </fieldset>

      {!splitting ? (
        <>
          {categorySelect(ids.category, category, setCategory, m.category)}
          {errors.category && <span className="error">{errors.category}</span>}
        </>
      ) : (
        <fieldset className="deductions split-lines">
          <legend>{m.splitHow}</legend>
          <div className="segmented">
            <input id={ids.equal} type="radio" name="split-how" checked={!byAmount} onChange={() => setByAmount(false)} />
            <label htmlFor={ids.equal}>{m.equal}</label>
            <input id={ids.byAmount} type="radio" name="split-how" checked={byAmount} onChange={() => setByAmount(true)} />
            <label htmlFor={ids.byAmount}>{m.byAmount}</label>
          </div>
          {lines.map((l, i) => (
            <div key={l.key} className="split-row">
              {categorySelect(`${ids.lines}-${l.key}`, l.category, (v) => update(l.key, { category: v }), `${m.category} ${i + 1}`, true)}
              {byAmount ? (
                <div className="field">
                  <label htmlFor={`${ids.lines}-${l.key}-amount`} className="visually-hidden">
                    {`${m.total} ${i + 1}`}
                  </label>
                  <div className="input-row">
                    <input
                      id={`${ids.lines}-${l.key}-amount`}
                      inputMode="decimal"
                      autoComplete="off"
                      className="num"
                      value={l.amount}
                      onChange={(e) => update(l.key, { amount: e.target.value })}
                      placeholder="0.00"
                    />
                  </div>
                </div>
              ) : (
                <span className="num split-part">{equalParts ? money(equalParts[i]!) : '—'}</span>
              )}
              {lines.length > 2 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                  aria-label={`${m.remove} ${i + 1}`}
                >
                  {m.remove}
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={() => setLines((ls) => [...ls, { key: nextKey.current++, category: '', amount: '' }])}
            disabled={lines.length >= 20}
          >
            {m.addLine}
          </button>
          {byAmount && remaining !== null && (
            <p className={`split-status ${remaining === 0n ? '' : 'is-off'}`} aria-live="polite">
              {format(m.assigned, { assigned: money(assigned), total: money(totalMinor!) })}
              {remaining > 0n && ` · ${format(m.left, { amount: money(remaining) })}`}
              {remaining < 0n && ` · ${format(m.over, { amount: money(-remaining) })}`}
            </p>
          )}
          {errors.lines && <span className="error">{errors.lines}</span>}
        </fieldset>
      )}

      <div className="field">
        <label htmlFor={ids.receipt}>{m.receipt}</label>
        <input
          ref={fileInput}
          id={ids.receipt}
          type="file"
          accept={RECEIPT_TYPES.join(',')}
          aria-describedby={`${ids.receipt}-help`}
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <span id={`${ids.receipt}-help`} className="hint-text">
          {m.receiptHelp}
        </span>
      </div>

      <div className="field">
        <label htmlFor={ids.note}>{m.note}</label>
        <div className="input-row">
          <input id={ids.note} maxLength={200} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} placeholder={m.noteHint} />
        </div>
      </div>

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
    </form>
  );
}
