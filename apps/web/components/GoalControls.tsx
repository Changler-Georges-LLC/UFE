'use client';

import { Estimate } from '@/components/Treatment';
import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { ACTIONS, type Commitments, emergencyTarget, type GoalAction, type GoalKind, type GoalView, linkableAccounts } from '@/lib/goals';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type M = Messages['goals'];

interface ApiError {
  code?: string;
  details?: { goalName?: string };
}

function errorText(err: ApiError | undefined, m: M): string {
  switch (err?.code) {
    case 'account_already_linked':
      return format(m.errors.linked, { name: err.details?.goalName ?? '' });
    case 'account_not_money':
      return m.errors.notMoney;
    case 'reason_required':
      return m.errors.reason;
    case 'goal_transition_invalid':
      return m.errors.transition;
    case 'goal_closed':
      return m.errors.closed;
    case 'no_commitments':
      return m.errors.noCommitments;
    case 'emergency_fund_exists':
      return m.errors.exists;
    default:
      return m.errors.generic;
  }
}

/**
 * US-028: one goal — what it aims at and by when, the moves its status allows, and its whole
 * history, a pause and its reason included (AC-06.6).
 */
export function GoalCard({
  spaceId,
  goal,
  accounts,
  currency,
  locale,
  canEdit,
  m,
  names,
  tr,
}: {
  spaceId: string;
  goal: GoalView;
  accounts: LedgerAccount[];
  currency: string;
  locale: Locale;
  canEdit: boolean;
  m: M;
  names: Messages['accountNames'];
  /** US-082: the monthly set-aside is an estimate, shown with its basis. */
  tr: Messages['treatments'];
}) {
  const router = useRouter();
  const ids = { reason: useId(), name: useId(), target: useId(), date: useId(), account: useId() };
  const g = goal;
  const money = (minor: string) => formatMinor(minor, currency, locale);
  const loc = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const when = (iso: string) => new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));
  const linkable = linkableAccounts(accounts);
  const linked = accounts.find((a) => a.id === g.linkedAccountId);
  const open = g.status === 'active' || g.status === 'paused';

  const [mode, setMode] = useState<'pause' | 'abandon' | 'edit' | null>(null);
  const [reason, setReason] = useState('');
  const [name, setName] = useState(g.name);
  const [target, setTarget] = useState('');
  const [months, setMonths] = useState(String(g.months ?? 3));
  const [date, setDate] = useState(g.targetDate);
  const [account, setAccount] = useState(g.linkedAccountId ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(path: string, method: 'POST' | 'PATCH', body: Record<string, unknown>) {
    setError(null);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/goals/${g.id}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setMode(null);
      setReason('');
      return router.refresh();
    }
    setError(errorText(((await res?.json().catch(() => null)) as { error?: ApiError } | null)?.error, m));
  }

  function act(action: GoalAction) {
    if (action === 'pause' || action === 'abandon') {
      setMode(action);
      setError(null);
      return;
    }
    void send(`/${action}`, 'POST', {});
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mode === 'pause' || mode === 'abandon') {
      if (mode === 'pause' && !reason.trim()) return setError(m.errors.reason);
      return void send(`/${mode}`, 'POST', reason.trim() ? { reason: reason.trim() } : {});
    }
    const targetMinor = target.trim() ? parseAmountToMinor(target, locale, currency) : undefined;
    if (targetMinor === null) return setError(m.errors.amount);
    const monthCount = Number(months);
    if (g.derivation && !(Number.isInteger(monthCount) && monthCount >= 1 && monthCount <= 24)) return setError(m.errors.months);
    if (!name.trim()) return setError(m.errors.name);
    if (!date) return setError(m.errors.date);
    const body: Record<string, unknown> = {};
    if (name.trim() !== g.name) body.name = name.trim();
    if (!g.derivation && targetMinor && targetMinor !== g.targetMinor) body.targetMinor = targetMinor;
    if (g.derivation && monthCount !== g.months) body.months = monthCount;
    if (date !== g.targetDate) body.targetDate = date;
    if ((account || null) !== g.linkedAccountId) body.linkedAccountId = account || null;
    if (Object.keys(body).length === 0) return setMode(null);
    void send('', 'PATCH', body);
  }

  const timing = g.pastDate ? m.pastDate : g.monthsLeft === 0 ? m.thisMonth : g.monthsLeft === 1 ? m.monthsLeftOne : format(m.monthsLeft, { count: String(g.monthsLeft) });
  const tagClass = g.status === 'paused' ? 'tag-orange' : g.status === 'achieved' ? 'tag-blue' : '';

  return (
    <section className={`card wide-card goal-card is-${g.status}`} aria-labelledby={`goal-${g.id}`}>
      <div className="card-head">
        <h2 id={`goal-${g.id}`}>{g.name}</h2>
        <span className="goal-tags">
          {g.derivation && g.name !== m.emergency.tag && <span className="tag tag-blue">{m.emergency.tag}</span>}
          <span className={`tag ${tagClass}`}>{m.states[g.status]}</span>
        </span>
      </div>
      <dl className="income-compare">
        <div>
          <dt>{m.target}</dt>
          <dd className="num">{money(g.targetMinor)}</dd>
        </div>
        <div>
          <dt>{format(m.by, { date: day(g.targetDate) })}</dt>
          <dd className={g.pastDate ? 'budget-over' : ''}>{open ? timing : '—'}</dd>
        </div>
      </dl>
      {g.derivation && <Derivation derivation={g.derivation} money={money} m={m} />}
      <p className="hint-text">
        {linked ? format(m.linked, { account: accountName(linked, names) }) : m.notLinked}
        {g.note && ` · ${g.note}`}
      </p>
      {/* FR-060 / AC-06.1: progress is the account's balance, read fresh — nothing to keep in step. */}
      {g.progress ? (
        <>
          <span
            className="goal-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={g.progress.percent}
            aria-label={format(m.progress.saved, { saved: money(g.progress.savedMinor), target: money(g.targetMinor) })}
          >
            <span className={`goal-bar-fill ${g.progress.reached ? 'is-reached' : ''}`} style={{ width: `${g.progress.percent}%` }} />
          </span>
          <p className="hint-text">
            {format(m.progress.saved, { saved: money(g.progress.savedMinor), target: money(g.targetMinor) })} · {g.progress.percent}%
          </p>
          {g.progress.reached ? (
            open && <p className="debt-next">{m.progress.reached}</p>
          ) : g.setAside ? (
            // FR-061: the even monthly amount, this month included; it grows if months pass with nothing put in.
            <Estimate label={tr.estimate} basis={format(tr.goalBasis, { target: money(g.targetMinor), date: day(g.targetDate) })}>
              {g.setAside.months === 1
                ? format(m.progress.setAsideNow, { amount: money(g.setAside.monthlyMinor) })
                : format(m.progress.setAside, { amount: money(g.setAside.monthlyMinor), count: String(g.setAside.months) })}
            </Estimate>
          ) : (
            open && g.pastDate && <p className="budget-over">{format(m.progress.behind, { amount: money(g.progress.remainingMinor) })}</p>
          )}
        </>
      ) : (
        open && <p className="hint-text">{m.progress.noAccount}</p>
      )}

      {canEdit && (
        <div className="expected-actions goal-actions">
          {ACTIONS[g.status].map((action) => (
            <button
              key={action}
              type="button"
              className="btn btn-ghost btn-small"
              disabled={busy}
              aria-expanded={action === 'pause' || action === 'abandon' ? mode === action : undefined}
              onClick={() => act(action)}
            >
              {m.actions[action]}
            </button>
          ))}
          {open && (
            <button
              type="button"
              className="btn btn-ghost btn-small"
              aria-expanded={mode === 'edit'}
              onClick={() => {
                setMode('edit');
                setError(null);
              }}
            >
              {m.edit.open}
            </button>
          )}
        </div>
      )}
      {error && !mode && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}

      {mode && (
        <form className="settle-form" onSubmit={submit} noValidate>
          {error && (
            <div className="notice notice-error" role="alert">
              {error}
            </div>
          )}
          {mode === 'edit' ? (
            <>
              <div className="field">
                <label htmlFor={ids.name}>{m.form.name}</label>
                <div className="input-row">
                  <input id={ids.name} maxLength={80} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
              </div>
              <div className="field-row">
                {g.derivation ? (
                  <div className="field">
                    <label htmlFor={ids.target}>{m.form.months}</label>
                    <div className="input-row">
                      <input id={ids.target} type="number" min={1} max={24} inputMode="numeric" className="num" value={months} onChange={(e) => setMonths(e.target.value)} />
                    </div>
                  </div>
                ) : (
                  <div className="field">
                    <label htmlFor={ids.target}>
                      {m.form.target} ({currency === 'DOP' ? 'RD$' : currency})
                    </label>
                    <div className="input-row">
                      <input
                        id={ids.target}
                        inputMode="decimal"
                        className="num"
                        autoComplete="off"
                        value={target}
                        onChange={(e) => setTarget(e.target.value)}
                        placeholder={money(g.targetMinor).replace(/[^\d.,]/g, '')}
                      />
                    </div>
                  </div>
                )}
                <div className="field">
                  <label htmlFor={ids.date}>{m.form.date}</label>
                  <div className="input-row">
                    <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                  </div>
                </div>
              </div>
              <div className="field">
                <label htmlFor={ids.account}>{m.form.account}</label>
                <div className="input-row">
                  <select id={ids.account} value={account} onChange={(e) => setAccount(e.target.value)}>
                    <option value="">{m.form.noAccount}</option>
                    {linkable.map((a) => (
                      <option key={a.id} value={a.id}>
                        {accountName(a, names)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </>
          ) : (
            <div className="field">
              <label htmlFor={ids.reason}>{m.reason[mode]}</label>
              <div className="input-row">
                <input
                  id={ids.reason}
                  maxLength={200}
                  autoComplete="off"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  aria-describedby={`${ids.reason}-help`}
                  required={mode === 'pause'}
                />
              </div>
              <span id={`${ids.reason}-help`} className="hint-text">
                {m.reason.help}
              </span>
            </div>
          )}
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {busy ? m.reason.working : mode === 'edit' ? m.edit.submit : m.reason.submit}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setMode(null)} disabled={busy}>
              {m.reason.cancel}
            </button>
          </div>
        </form>
      )}

      {/* FR-063 / AC-06.6: nothing that happened to the goal is lost — a pause keeps its reason. */}
      <details className="goal-history">
        <summary>{m.historyTitle}</summary>
        <ol className="goal-events">
          {g.history.map((e, i) => (
            <li key={`${e.at}-${i}`} className={`goal-event is-${e.kind}`}>
              <span className="goal-event-head">
                <strong>{m.events[e.kind]}</strong>
                <time dateTime={e.at} className="hint-text">
                  {when(e.at)}
                </time>
              </span>
              {e.reason && <span className="goal-event-reason">“{e.reason}”</span>}
              {e.changes && (
                <span className="hint-text">{Object.keys(e.changes).map((f) => m.fields[f as keyof M['fields']] ?? f).join(', ')}</span>
              )}
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}

/**
 * AC-06.2: the emergency fund's sum in plain sight — months × monthly commitments = target — and,
 * one tap away, each payment that makes up the month.
 */
function Derivation({ derivation, money, m }: { derivation: NonNullable<GoalView['derivation']>; money: (minor: string) => string; m: M }) {
  const d = derivation;
  const values = { months: String(d.months), monthly: money(d.monthlyMinor), target: money(emergencyTarget(d.months, d.monthlyMinor)) };
  if (d.lines.length === 0) return <p className="budget-over">{m.emergency.none}</p>;
  return (
    <details className="goal-derivation">
      <summary>
        <span className="num">{format(d.months === 1 ? m.emergency.formulaOne : m.emergency.formula, values)}</span>
      </summary>
      <p className="hint-text">{format(m.emergency.linesTitle, { monthly: values.monthly })}</p>
      <ul className="goal-lines">
        {d.lines.map((l) => (
          <li key={l.obligationId}>
            <span>
              {l.payee}
              {l.cadence !== 'monthly' && (
                <span className="hint-text"> · {format(m.emergency.line, { amount: money(l.amountMinor), cadence: m.emergency.cadences[l.cadence] })}</span>
              )}
            </span>
            <span className="num">{money(l.monthlyMinor)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** US-028: a new goal — a name, how much, by when, and optionally the account that holds it. */
export function GoalForm({
  spaceId,
  accounts,
  usedAccountIds,
  commitments,
  hasEmergencyFund,
  currency,
  today,
  locale,
  m,
  names,
}: {
  spaceId: string;
  accounts: LedgerAccount[];
  /** Accounts already counted by an open goal: offered last and refused by the API. */
  usedAccountIds: string[];
  /** US-030: the space's monthly commitments, for an emergency fund's figure. */
  commitments: Commitments;
  /** Whether an open emergency fund already exists; a space keeps one. */
  hasEmergencyFund: boolean;
  currency: string;
  today: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const f = m.form;
  const ids = { kind: useId(), name: useId(), target: useId(), months: useId(), date: useId(), account: useId(), note: useId() };
  const linkable = linkableAccounts(accounts).filter((a) => !usedAccountIds.includes(a.id));
  const [kind, setKind] = useState<GoalKind>('custom');
  const [months, setMonths] = useState('3');
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [date, setDate] = useState('');
  const [account, setAccount] = useState('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const emergency = kind === 'emergency_fund';
    const monthCount = Number(months);
    const targetMinor = emergency ? null : parseAmountToMinor(target, locale, currency);
    const finalName = name.trim() || (emergency ? f.emergencyName : '');
    if (!finalName) return setMessage({ ok: false, text: m.errors.name });
    if (emergency && !(Number.isInteger(monthCount) && monthCount >= 1 && monthCount <= 24)) return setMessage({ ok: false, text: m.errors.months });
    if (emergency && commitments.monthlyMinor === '0') return setMessage({ ok: false, text: m.errors.noCommitments });
    if (!emergency && !targetMinor) return setMessage({ ok: false, text: m.errors.amount });
    if (!date) return setMessage({ ok: false, text: m.errors.date });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/goals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        name: finalName,
        ...(emergency ? { kind, months: monthCount } : { targetMinor }),
        targetDate: date,
        ...(account ? { linkedAccountId: account } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setMessage({ ok: true, text: format(f.saved, { name: finalName }) });
      setKind('custom');
      setName('');
      setTarget('');
      setDate('');
      setAccount('');
      setNote('');
      return router.refresh();
    }
    setMessage({ ok: false, text: errorText(((await res?.json().catch(() => null)) as { error?: ApiError } | null)?.error, m) });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="goal-form-title">
      <h2 id="goal-form-title">{f.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={ids.kind}>{f.kind}</label>
        <div className="input-row">
          <select id={ids.kind} value={kind} onChange={(e) => setKind(e.target.value as GoalKind)}>
            <option value="custom">{f.kindCustom}</option>
            <option value="emergency_fund" disabled={hasEmergencyFund}>
              {f.kindEmergency}
            </option>
          </select>
        </div>
        {hasEmergencyFund && <span className="hint-text">{f.exists}</span>}
      </div>
      <div className="field">
        <label htmlFor={ids.name}>{f.name}</label>
        <div className="input-row">
          <input
            id={ids.name}
            maxLength={80}
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={kind === 'emergency_fund' ? f.emergencyName : f.nameHint}
          />
        </div>
      </div>
      {kind === 'emergency_fund' &&
        (commitments.monthlyMinor === '0' ? (
          <div className="notice notice-error">
            {f.noCommitments} <Link href="/compromisos">{f.toCommitments}</Link>
          </div>
        ) : (
          // AC-06.2: the figure and how it is reached, before anything is saved.
          <p className="goal-formula num" aria-live="polite">
            {Number.isInteger(Number(months)) && Number(months) >= 1 && Number(months) <= 24
              ? format(Number(months) === 1 ? m.emergency.formulaOne : m.emergency.formula, {
                  months,
                  monthly: formatMinor(commitments.monthlyMinor, currency, locale),
                  target: formatMinor(emergencyTarget(Number(months), commitments.monthlyMinor), currency, locale),
                })
              : m.errors.months}
          </p>
        ))}
      <div className="field-row">
        {kind === 'emergency_fund' ? (
          <div className="field">
            <label htmlFor={ids.months}>{f.months}</label>
            <div className="input-row">
              <input
                id={ids.months}
                type="number"
                min={1}
                max={24}
                inputMode="numeric"
                className="num"
                value={months}
                onChange={(e) => setMonths(e.target.value)}
                aria-describedby={`${ids.months}-help`}
              />
            </div>
            <span id={`${ids.months}-help`} className="hint-text">
              {f.monthsHelp}
            </span>
          </div>
        ) : (
          <div className="field">
            <label htmlFor={ids.target}>
              {f.target} ({currency === 'DOP' ? 'RD$' : currency})
            </label>
            <div className="input-row">
              <input id={ids.target} inputMode="decimal" className="num" autoComplete="off" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="0.00" />
            </div>
          </div>
        )}
        <div className="field">
          <label htmlFor={ids.date}>{f.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.account}>{f.account}</label>
        <div className="input-row">
          <select id={ids.account} value={account} onChange={(e) => setAccount(e.target.value)} aria-describedby={`${ids.account}-help`}>
            <option value="">{f.noAccount}</option>
            {linkable.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)}
              </option>
            ))}
          </select>
        </div>
        <span id={`${ids.account}-help`} className="hint-text">
          {f.accountHelp}
        </span>
      </div>
      <div className="field">
        <label htmlFor={ids.note}>{f.note}</label>
        <div className="input-row">
          <input id={ids.note} maxLength={200} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? f.submitting : f.submit}
      </button>
    </form>
  );
}
