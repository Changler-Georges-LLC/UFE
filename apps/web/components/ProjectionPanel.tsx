'use client';

import { DEFAULT_ANNUAL_RETURN_BP, type Locale, PROJECTION_LIMITS } from '@ufe/shared';
import { useId, useState } from 'react';
import { Estimate } from '@/components/Treatment';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor, parseAmountToMinor } from '@/lib/money';
import type { Projection } from '@/lib/retirement';

/**
 * US-115 / FR-263, AC-25.5: what the fund could accumulate on stated assumptions — shown as an estimate,
 * its assumptions in the same unit as the figure. Never a pension amount, never an entitlement.
 */
export function ProjectionPanel({ spaceId, locale, t }: { spaceId: string; locale: Locale; t: Messages['retirement'] }) {
  const id = useId();
  const p = t.projection;
  const [years, setYears] = useState('20');
  const [pct, setPct] = useState(String(DEFAULT_ANNUAL_RETURN_BP / 100));
  const [monthly, setMonthly] = useState('');
  const [result, setResult] = useState<Projection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tag = locale === 'es' ? 'es-DO' : locale;

  async function calculate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const bp = Math.round(Number(pct.replace(',', '.')) * 100);
    const monthlyMinor = monthly.trim() ? parseAmountToMinor(monthly, locale) : null;
    if (!Number.isFinite(bp) || bp < 0 || bp > PROJECTION_LIMITS.maxAnnualReturnBp || (monthly.trim() && (!monthlyMinor || monthlyMinor.startsWith('-')))) {
      setError(t.errors.amount);
      return;
    }
    setBusy(true);
    const q = new URLSearchParams({ years, annualReturnBp: String(bp), ...(monthlyMinor ? { monthlyContributionMinor: monthlyMinor } : {}) });
    const res = await fetch(`/v1/spaces/${spaceId}/retirement/projection?${q}`, { credentials: 'same-origin' }).catch(() => null);
    setBusy(false);
    if (res?.ok) setResult(((await res.json()) as { projection: Projection }).projection);
    else setError(t.errors.generic);
  }

  const money = (minor: string, currency: string) => formatMinor(minor, currency, locale);
  const basis = result
    ? format(p.basis, {
        start: money(result.assumptions.startBalanceMinor, result.assumptions.currency),
        asOf: result.assumptions.balanceAsOf ? format(p.asOf, { date: new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${result.assumptions.balanceAsOf}T12:00:00Z`)) }) : '',
        monthly: money(result.assumptions.monthlyContributionMinor, result.assumptions.currency),
        years: String(result.assumptions.years),
        pct: new Intl.NumberFormat(tag, { maximumFractionDigits: 2 }).format(result.assumptions.annualReturnBp / 100),
        contributed: money(result.contributedMinor, result.assumptions.currency),
      })
    : '';

  return (
    <div className="stack">
      <form className="stack" onSubmit={calculate}>
        <div className="field-row">
          <div className="field">
            <label htmlFor={`${id}-years`}>{p.years}</label>
            <div className="input-row">
              <input id={`${id}-years`} type="number" min={1} max={PROJECTION_LIMITS.maxYears} value={years} required onChange={(e) => setYears(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${id}-pct`}>{p.returnPct}</label>
            <div className="input-row">
              <input id={`${id}-pct`} inputMode="decimal" value={pct} required onChange={(e) => setPct(e.target.value)} />
            </div>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-monthly`}>{p.monthly}</label>
          <div className="input-row">
            <input id={`${id}-monthly`} inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} />
          </div>
        </div>
        <button type="submit" className="btn btn-ghost btn-small" disabled={busy}>
          {p.calculate}
        </button>
      </form>
      {result && (
        <Estimate label={p.label} basis={basis}>
          {format(p.figure, { amount: money(result.estimatedBalanceMinor, result.assumptions.currency) })}
        </Estimate>
      )}
      {error && (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      )}
    </div>
  );
}
