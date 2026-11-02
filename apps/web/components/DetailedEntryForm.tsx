'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, checkBalance, type DraftLine, type LedgerAccount, TYPE_ORDER } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type Row = { key: number; accountId: string; direction: 'debit' | 'credit'; amount: string };

const MAX_LINES = 50;

/**
 * US-010: an entry with any number of lines. The balance is checked as the person types, the same
 * rule is checked again on submit, and the API and the database check it a third and fourth time.
 */
export function DetailedEntryForm({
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
  m: Messages['ledger'];
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const d = m.detailed;
  const ids = { date: useId(), description: useId() };
  const nextKey = useRef(3);
  const [rows, setRows] = useState<Row[]>([
    { key: 1, accountId: '', direction: 'debit', amount: '' },
    { key: 2, accountId: '', direction: 'credit', amount: '' },
  ]);
  const [date, setDate] = useState(today);
  const [description, setDescription] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idempotencyKey = useRef<string | null>(null);

  const money = (minor: string) => formatMinor(minor, currency, locale);
  const drafts: DraftLine[] = rows.map((r) => ({
    accountId: r.accountId,
    direction: r.direction,
    amountMinor: parseAmountToMinor(r.amount, locale, currency),
  }));
  const check = checkBalance(drafts);
  const anyAmount = drafts.some((l) => l.amountMinor);
  const difference = check.differenceMinor.replace('-', '');

  const postable = accounts.filter((a) => !a.isGroup && !a.archived);
  const groups = TYPE_ORDER.map((type) => ({ type, accounts: postable.filter((a) => a.type === type) })).filter(
    (g) => g.accounts.length > 0,
  );

  function update(key: number, patch: Partial<Row>) {
    setRows((current) => current.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    // Any change makes it a different entry, so it gets a new key when submitted, and an
    // earlier refusal no longer describes it.
    idempotencyKey.current = null;
    setFormError(null);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSaved(null);
    if (drafts.some((l) => !l.accountId || !l.amountMinor)) {
      setFormError(d.errors.lines);
      return;
    }
    if (!check.balanced) {
      setFormError(format(d.errors.unbalanced, { debits: money(check.debitsMinor), credits: money(check.creditsMinor) }));
      return;
    }
    if (!description.trim()) {
      setFormError(m.errors.description);
      return;
    }

    idempotencyKey.current ??= crypto.randomUUID();
    setSubmitting(true);
    const res = await fetch(`/v1/spaces/${spaceId}/entries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey.current },
      credentials: 'same-origin',
      body: JSON.stringify({ date, description: description.trim(), lines: drafts }),
    }).catch(() => null);
    setSubmitting(false);

    if (res?.ok) {
      idempotencyKey.current = null;
      setSaved(description.trim());
      setRows([
        { key: nextKey.current++, accountId: '', direction: 'debit', amount: '' },
        { key: nextKey.current++, accountId: '', direction: 'credit', amount: '' },
      ]);
      setDescription('');
      router.refresh();
      return;
    }
    if (res?.status === 401) {
      router.replace('/entrar');
      return;
    }
    // The server is the authority; if it disagrees, say what it found.
    const body = (await res?.json().catch(() => null)) as { error?: { code?: string; details?: Record<string, string> } } | null;
    if (body?.error?.code === 'entry_unbalanced' && body.error.details) {
      setFormError(
        format(d.errors.unbalanced, {
          debits: money(body.error.details.debitsMinor ?? '0'),
          credits: money(body.error.details.creditsMinor ?? '0'),
        }),
      );
    } else {
      setFormError(m.errors.generic);
    }
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="detailed-title">
      <h2 id="detailed-title">{d.title}</h2>
      <p>{d.lead}</p>

      <div role="status">{saved && <div className="notice notice-ok">{format(m.saved, { description: saved })}</div>}</div>
      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}

      <ol className="draft-lines">
        {rows.map((row, i) => {
          const n = String(i + 1);
          return (
            <li key={row.key} className="draft-line">
              <fieldset>
                <legend className="visually-hidden">{format(d.line, { n })}</legend>
                <div className="input-row">
                  <select
                    aria-label={`${d.account} · ${format(d.line, { n })}`}
                    value={row.accountId}
                    onChange={(e) => update(row.key, { accountId: e.target.value })}
                  >
                    <option value="">{m.choose}</option>
                    {groups.map((g) => (
                      <optgroup key={g.type} label={m.types[g.type]}>
                        {g.accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {accountName(a, names)}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div className="draft-line-row">
                  <div className="input-row">
                    <select
                      aria-label={`${d.side} · ${format(d.line, { n })}`}
                      value={row.direction}
                      onChange={(e) => update(row.key, { direction: e.target.value as 'debit' | 'credit' })}
                    >
                      <option value="debit">{d.debit}</option>
                      <option value="credit">{d.credit}</option>
                    </select>
                  </div>
                  <div className="input-row">
                    <input
                      aria-label={`${d.amount} · ${format(d.line, { n })}`}
                      inputMode="decimal"
                      autoComplete="off"
                      className="num"
                      value={row.amount}
                      onChange={(e) => update(row.key, { amount: e.target.value })}
                      placeholder={d.amountPlaceholder}
                    />
                  </div>
                  {rows.length > 2 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      aria-label={format(d.removeLine, { n })}
                      onClick={() => {
                        setRows((current) => current.filter((r) => r.key !== row.key));
                        idempotencyKey.current = null;
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              </fieldset>
            </li>
          );
        })}
      </ol>

      {rows.length < MAX_LINES && (
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            setRows((current) => [...current, { key: nextKey.current++, accountId: '', direction: 'debit', amount: '' }]);
            idempotencyKey.current = null;
          }}
        >
          + {d.addLine}
        </button>
      )}

      <div className={`balance-check ${!anyAmount ? '' : check.balanced ? 'is-balanced' : 'is-off'}`} aria-live="polite">
        <dl>
          <div>
            <dt>{d.debits}</dt>
            <dd className="num">{money(check.debitsMinor)}</dd>
          </div>
          <div>
            <dt>{d.credits}</dt>
            <dd className="num">{money(check.creditsMinor)}</dd>
          </div>
          <div>
            <dt>{d.difference}</dt>
            <dd className="num">{money(difference)}</dd>
          </div>
        </dl>
        <p>{!anyAmount ? d.empty : check.balanced ? d.balanced : format(d.unbalanced, { amount: money(difference) })}</p>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.date}>{m.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.description}>{m.description}</label>
        <div className="input-row">
          <input
            id={ids.description}
            maxLength={200}
            autoComplete="off"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={m.descriptionHint}
          />
        </div>
      </div>

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
    </form>
  );
}
