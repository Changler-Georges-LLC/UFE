'use client';

import { type Locale, RETIREMENT_SOURCES, type RetirementSource } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { parseAmountToMinor } from '@/lib/money';
import { retirementError } from '@/lib/retirement';

/** US-115 / FR-261: a contribution or a fund balance, each with where it came from. */
export function RetirementForms({ spaceId, today, locale, t }: { spaceId: string; today: string; locale: Locale; t: Messages['retirement'] }) {
  const id = useId();
  const router = useRouter();
  const f = t.form;
  const [c, setC] = useState({ period: today.slice(0, 7), employer: '', amount: '', salary: '', source: 'user_reported' as RetirementSource, statementOn: '' });
  const [b, setB] = useState({ fund: '', asOf: today, balance: '', source: 'user_reported' as RetirementSource, statementOn: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(path: string, body: unknown, reset: () => void) {
    setBusy(true);
    setError(null);
    const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      reset();
      router.refresh();
      return;
    }
    setError(await retirementError(res, t));
  }

  const sourcePicker = (value: RetirementSource, statementOn: string, onSource: (s: RetirementSource) => void, onDate: (d: string) => void, key: string) => (
    <div className="field-row">
      <div className="field">
        <label htmlFor={`${id}-${key}-source`}>{f.source}</label>
        <div className="input-row">
          <select id={`${id}-${key}-source`} value={value} onChange={(e) => onSource(e.target.value as RetirementSource)}>
            {RETIREMENT_SOURCES.map((s) => (
              <option key={s} value={s}>
                {t.sources[s]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {value === 'statement' && (
        <div className="field">
          <label htmlFor={`${id}-${key}-stmt`}>{f.statementOn}</label>
          <div className="input-row">
            <input id={`${id}-${key}-stmt`} type="date" value={statementOn} max={today} required onChange={(e) => onDate(e.target.value)} />
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="stack">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const amountMinor = parseAmountToMinor(c.amount, locale);
          const salaryMinor = c.salary.trim() ? parseAmountToMinor(c.salary, locale) : null;
          if (!amountMinor || amountMinor.startsWith('-') || amountMinor === '0' || (c.salary.trim() && (!salaryMinor || salaryMinor.startsWith('-')))) {
            setError(t.errors.amount);
            return;
          }
          void send(
            `/v1/spaces/${spaceId}/retirement/contributions`,
            { period: c.period, employer: c.employer, amountMinor, salaryMinor, source: c.source, statementOn: c.source === 'statement' ? c.statementOn : null },
            () => setC((x) => ({ ...x, amount: '', salary: '' })),
          );
        }}
      >
        <p className="person-name">{f.contributionTitle}</p>
        <div className="field-row">
          <div className="field">
            <label htmlFor={`${id}-month`}>{f.month}</label>
            <div className="input-row">
              <input id={`${id}-month`} type="month" value={c.period} max={today.slice(0, 7)} required onChange={(e) => setC({ ...c, period: e.target.value })} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${id}-employer`}>{f.employer}</label>
            <div className="input-row">
              <input id={`${id}-employer`} value={c.employer} maxLength={120} required onChange={(e) => setC({ ...c, employer: e.target.value })} />
            </div>
          </div>
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor={`${id}-amount`}>{f.amount}</label>
            <div className="input-row">
              <input id={`${id}-amount`} inputMode="decimal" value={c.amount} required onChange={(e) => setC({ ...c, amount: e.target.value })} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${id}-salary`}>{f.salary}</label>
            <div className="input-row">
              <input id={`${id}-salary`} inputMode="decimal" value={c.salary} onChange={(e) => setC({ ...c, salary: e.target.value })} />
            </div>
          </div>
        </div>
        {sourcePicker(c.source, c.statementOn, (s) => setC({ ...c, source: s }), (d) => setC({ ...c, statementOn: d }), 'c')}
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? f.saving : f.save}
        </button>
      </form>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const balanceMinor = parseAmountToMinor(b.balance, locale);
          if (!balanceMinor || balanceMinor.startsWith('-')) {
            setError(t.errors.amount);
            return;
          }
          void send(`/v1/spaces/${spaceId}/retirement/balances`, { fund: b.fund, asOf: b.asOf, balanceMinor, source: b.source, statementOn: b.source === 'statement' ? b.statementOn : null }, () => setB((x) => ({ ...x, balance: '' })));
        }}
      >
        <p className="person-name">{f.balanceTitle}</p>
        <div className="field-row">
          <div className="field">
            <label htmlFor={`${id}-fund`}>{f.fund}</label>
            <div className="input-row">
              <input id={`${id}-fund`} value={b.fund} maxLength={120} required onChange={(e) => setB({ ...b, fund: e.target.value })} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${id}-asof`}>{f.asOf}</label>
            <div className="input-row">
              <input id={`${id}-asof`} type="date" value={b.asOf} max={today} required onChange={(e) => setB({ ...b, asOf: e.target.value })} />
            </div>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-balance`}>{f.balance}</label>
          <div className="input-row">
            <input id={`${id}-balance`} inputMode="decimal" value={b.balance} required onChange={(e) => setB({ ...b, balance: e.target.value })} />
          </div>
        </div>
        {sourcePicker(b.source, b.statementOn, (s) => setB({ ...b, source: s }), (d) => setB({ ...b, statementOn: d }), 'b')}
        <button type="submit" className="btn btn-ghost btn-small" disabled={busy}>
          {f.saveBalance}
        </button>
      </form>
      {error && (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      )}
    </div>
  );
}
