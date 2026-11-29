'use client';

import type { Locale, PayFrequency } from '@ufe/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { DEDUCTION_TYPES, type DeductionType, depositAccounts, payslipNet } from '@/lib/income';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, minorToInput, parseAmountToMinor } from '@/lib/money';

interface Row {
  key: number;
  type: DeductionType;
  name: string;
  amount: string;
}

type Errors = Partial<Record<'employer' | 'gross' | 'deposit', string>> & { rows?: Record<number, string> };

/** The deductions most Dominican payslips carry, ready to fill in; any can be removed. */
const STARTING_ROWS: DeductionType[] = ['health', 'pension', 'income_tax'];

/** US-017: gross, each deduction named and typed, and the net worked out — never typed (FR-038). */
export function PayslipForm({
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
  m: Messages['income']['payslip'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const defaultName = (type: DeductionType) => (type === 'other' ? '' : m.defaultNames[type]);
  const ids = { employer: useId(), date: useId(), gross: useId(), deposit: useId(), rows: useId(), frequency: useId(), kind: useId() };
  const nextKey = useRef(STARTING_ROWS.length);
  const [employer, setEmployer] = useState('');
  const [date, setDate] = useState(today);
  const [gross, setGross] = useState('');
  const deposits = depositAccounts(accounts);
  const [deposit, setDeposit] = useState(deposits.find((a) => a.moneyKind === 'bank')?.id ?? '');
  const [rows, setRows] = useState<Row[]>(() =>
    STARTING_ROWS.map((type, key) => ({ key, type, name: defaultName(type), amount: '' })),
  );
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idempotencyKey = useRef<string | null>(null);
  // From the rule sets: what this salary usually has taken off — a suggestion the person can change.
  const [frequency, setFrequency] = useState<PayFrequency>('monthly');
  // Quick win: a salary, or the Regalía pascual — which carries no SFS, AFP or (up to its cap) ISR.
  const [kind, setKind] = useState<'salary' | 'christmas_salary'>('salary');
  const [suggesting, setSuggesting] = useState(false);
  const [suggestNote, setSuggestNote] = useState<{ ok: boolean; text: string; isrExempt?: boolean } | null>(null);

  const money = (minor: string) => formatMinor(minor, currency, locale);
  const grossMinor = parseAmountToMinor(gross, locale, currency);
  const filled = rows.filter((r) => r.amount.trim());
  const { deductionsMinor, netMinor } = payslipNet(
    grossMinor,
    filled.map((r) => parseAmountToMinor(r.amount, locale, currency)),
  );
  const netShort = netMinor !== null && BigInt(netMinor) <= 0n;

  if (deposits.length === 0) {
    return <div className="notice notice-info">{m.noAccounts}</div>;
  }

  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) =>
      rs.map((r) => {
        if (r.key !== key) return r;
        // Changing the type renames a line that still carries the old type's default name.
        const renamed = patch.type && r.name === defaultName(r.type) ? { name: defaultName(patch.type) } : {};
        return { ...r, ...renamed, ...patch };
      }),
    );
  const addRow = () => setRows((rs) => [...rs, { key: nextKey.current++, type: 'other', name: '', amount: '' }]);
  const removeRow = (key: number) => setRows((rs) => rs.filter((r) => r.key !== key));

  async function suggest() {
    setSuggestNote(null);
    if (!grossMinor) return setSuggestNote({ ok: false, text: m.suggestNeedsGross });
    setSuggesting(true);
    const res = await fetch(`/v1/spaces/${spaceId}/payslips/suggestion?grossMinor=${grossMinor}&payDate=${date}&frequency=${frequency}`, { credentials: 'same-origin' }).catch(() => null);
    setSuggesting(false);
    if (res?.status === 401) return router.replace('/entrar');
    const body = (await res?.json().catch(() => null)) as {
      suggestion?: { monthlyGrossMinor: string; isrExempt: boolean; deductions: { type: DeductionType; amountMinor: string }[] };
      error?: { code?: string };
    } | null;
    if (!res?.ok || !body?.suggestion) {
      const code = body?.error?.code as keyof typeof m.suggestErrors | undefined;
      return setSuggestNote({ ok: false, text: (code && m.suggestErrors[code]) || m.suggestErrors.generic });
    }
    const found = body.suggestion;
    // Fill each type's line, adding it if it was removed; an exempt ISR empties its line.
    setRows((rs) => {
      let next = [...rs];
      for (const type of ['health', 'pension', 'income_tax'] as const) {
        const minor = found.deductions.find((d) => d.type === type)?.amountMinor;
        const amount = minor ? minorToInput(minor, locale, currency) : '';
        const at = next.findIndex((r) => r.type === type);
        if (at >= 0) next[at] = { ...next[at]!, amount, name: next[at]!.name || defaultName(type) };
        else if (minor) next = [...next, { key: nextKey.current++, type, name: defaultName(type), amount }];
      }
      return next;
    });
    setSuggestNote({ ok: true, text: format(m.suggested, { amount: money(found.monthlyGrossMinor) }), isrExempt: found.isrExempt });
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSaved(null);
    const next: Errors = {};
    if (!employer.trim()) next.employer = m.errors.employer;
    if (!grossMinor) next.gross = m.errors.gross;
    if (!deposit) next.deposit = m.errors.deposit;
    const rowErrors: Record<number, string> = {};
    const deductions = [];
    // A line with neither a name nor an amount is simply left out.
    for (const r of rows.filter((r) => r.amount.trim() || r.name.trim())) {
      const amountMinor = parseAmountToMinor(r.amount, locale, currency);
      if (!amountMinor) rowErrors[r.key] = m.errors.deductionAmount;
      else if (!r.name.trim()) rowErrors[r.key] = m.errors.deductionName;
      else deductions.push({ type: r.type, name: r.name.trim(), amountMinor });
    }
    if (Object.keys(rowErrors).length) next.rows = rowErrors;
    setErrors(next);
    if (Object.keys(next).length > 0 || !grossMinor) return;
    if (netShort) {
      setFormError(m.errors.exceed);
      return;
    }

    idempotencyKey.current ??= crypto.randomUUID();
    setSubmitting(true);
    const res = await fetch(`/v1/spaces/${spaceId}/payslips`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey.current },
      credentials: 'same-origin',
      body: JSON.stringify({ employer: employer.trim(), payDate: date, grossMinor, deductions, depositAccountId: deposit, ...(kind === 'christmas_salary' ? { kind } : {}) }),
    }).catch(() => null);
    setSubmitting(false);
    if (res?.ok) {
      idempotencyKey.current = null;
      const { payslip } = (await res.json()) as { payslip: { netMinor: string } };
      setSaved(money(payslip.netMinor));
      setGross('');
      setRows((rs) => rs.map((r) => ({ ...r, amount: '' })));
      router.refresh();
      return;
    }
    if (res?.status === 401) {
      router.replace('/entrar');
      return;
    }
    const body = (await res?.json().catch(() => null)) as { error?: { code?: string } } | null;
    setFormError(body?.error?.code === 'deductions_exceed_gross' ? m.errors.exceed : m.errors.generic);
  }

  return (
    <form className="card wide-card payslip-form" onSubmit={onSubmit} noValidate aria-labelledby="payslip-title">
      <h2 id="payslip-title">{m.title}</h2>
      <p>{m.lead}</p>
      <div role="status">{saved && <div className="notice notice-ok">{format(m.saved, { amount: saved })}</div>}</div>
      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}

      <fieldset className="segmented">
        <legend className="visually-hidden">{m.kindLabel}</legend>
        {(['salary', 'christmas_salary'] as const).map((k) => (
          <span key={k}>
            <input
              id={`${ids.kind}-${k}`}
              type="radio"
              name="payslip-kind"
              checked={kind === k}
              onChange={() => {
                setKind(k);
                setSuggestNote(null);
                // The Regalía starts with no deduction amounts: it usually has none.
                if (k === 'christmas_salary') setRows((rs) => rs.map((r) => ({ ...r, amount: '' })));
              }}
            />
            <label htmlFor={`${ids.kind}-${k}`}>{m.kinds[k]}</label>
          </span>
        ))}
      </fieldset>

      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.employer}>{m.employer}</label>
          <div className="input-row" data-invalid={Boolean(errors.employer)}>
            <input
              id={ids.employer}
              maxLength={120}
              autoComplete="organization"
              value={employer}
              onChange={(e) => setEmployer(e.target.value)}
              placeholder={m.employerHint}
              aria-invalid={Boolean(errors.employer)}
            />
          </div>
          {errors.employer && <span className="error">{errors.employer}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.payDate}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.gross}>
            {m.gross} ({currency === 'DOP' ? 'RD$' : currency})
          </label>
          <div className="input-row" data-invalid={Boolean(errors.gross)}>
            <input
              id={ids.gross}
              inputMode="decimal"
              autoComplete="off"
              className="num"
              value={gross}
              onChange={(e) => setGross(e.target.value)}
              placeholder="85,000.00"
              aria-invalid={Boolean(errors.gross)}
            />
          </div>
          {errors.gross && <span className="error">{errors.gross}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.deposit}>{m.deposit}</label>
          <div className="input-row" data-invalid={Boolean(errors.deposit)}>
            <select id={ids.deposit} value={deposit} onChange={(e) => setDeposit(e.target.value)}>
              <option value="">{m.choose}</option>
              {deposits.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a, names)}
                </option>
              ))}
            </select>
          </div>
          {errors.deposit && <span className="error">{errors.deposit}</span>}
        </div>
      </div>

      <fieldset className="deductions">
        <legend>{m.deductions}</legend>
        <p className="hint-text">{m.deductionsLead}</p>
        {kind === 'christmas_salary' ? (
          <p className="notice notice-info">{m.christmasNote}</p>
        ) : (
          <div className="field-row payslip-suggest">
            <div className="field">
              <label htmlFor={ids.frequency}>{m.frequency}</label>
              <div className="input-row">
                <select id={ids.frequency} value={frequency} onChange={(e) => setFrequency(e.target.value as PayFrequency)}>
                  <option value="monthly">{m.frequencies.monthly}</option>
                  <option value="twice_monthly">{m.frequencies.twice_monthly}</option>
                </select>
              </div>
            </div>
            <button type="button" className="btn btn-ghost" onClick={suggest} disabled={suggesting}>
              {suggesting ? m.suggesting : m.suggest}
            </button>
          </div>
        )}
        <div role="status">
          {suggestNote && (
            <p className={`notice ${suggestNote.ok ? 'notice-info' : 'notice-error'}`}>
              {suggestNote.text}
              {suggestNote.isrExempt && ` ${m.isrExempt}`}
              {suggestNote.ok && (
                <>
                  {' '}
                  <Link href="/reglas">{m.rulesLink}</Link>
                </>
              )}
            </p>
          )}
        </div>
        {rows.map((r, i) => {
          const error = errors.rows?.[r.key];
          const rowId = `${ids.rows}-${r.key}`;
          return (
            <div key={r.key} className="deduction-row" data-invalid={Boolean(error)}>
              <div className="field">
                <label htmlFor={`${rowId}-type`} className={i > 0 ? 'visually-hidden' : undefined}>
                  {m.type}
                </label>
                <div className="input-row">
                  <select id={`${rowId}-type`} value={r.type} onChange={(e) => update(r.key, { type: e.target.value as DeductionType })}>
                    {DEDUCTION_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {m.types[t]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor={`${rowId}-name`} className={i > 0 ? 'visually-hidden' : undefined}>
                  {m.name}
                </label>
                <div className="input-row">
                  <input id={`${rowId}-name`} maxLength={80} autoComplete="off" value={r.name} onChange={(e) => update(r.key, { name: e.target.value })} />
                </div>
              </div>
              <div className="field">
                <label htmlFor={`${rowId}-amount`} className={i > 0 ? 'visually-hidden' : undefined}>
                  {m.amount}
                </label>
                <div className="input-row">
                  <input
                    id={`${rowId}-amount`}
                    inputMode="decimal"
                    autoComplete="off"
                    className="num"
                    value={r.amount}
                    onChange={(e) => update(r.key, { amount: e.target.value })}
                    placeholder="0.00"
                    aria-invalid={Boolean(error)}
                  />
                </div>
              </div>
              <button type="button" className="btn btn-ghost btn-small deduction-remove" onClick={() => removeRow(r.key)} aria-label={`${m.remove}: ${r.name || m.types[r.type]}`}>
                {m.remove}
              </button>
              {error && <span className="error deduction-error">{error}</span>}
            </div>
          );
        })}
        <button type="button" className="btn btn-ghost btn-small" onClick={addRow}>
          {m.addDeduction}
        </button>
      </fieldset>

      {/* AC-04.1: all three figures, visible together, before saving. */}
      <dl className="payslip-sum" aria-live="polite">
        <div>
          <dt>{m.grossLabel}</dt>
          <dd className="num">{grossMinor ? money(grossMinor) : '—'}</dd>
        </div>
        <div>
          <dt>− {m.deductionsLabel}</dt>
          <dd className="num">{money(deductionsMinor)}</dd>
        </div>
        <div className={`payslip-net ${netShort ? 'is-negative' : ''}`}>
          <dt>= {m.netLabel}</dt>
          <dd className="num">{netMinor !== null ? money(netMinor) : '—'}</dd>
        </div>
      </dl>

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
    </form>
  );
}
