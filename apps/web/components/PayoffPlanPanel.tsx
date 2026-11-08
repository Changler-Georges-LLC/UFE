import type { Locale } from '@ufe/shared';
import { type PayoffPlan, savingsVsMinimums } from '@/lib/debts';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';
import { Estimate, Treatment } from '@/components/Treatment';

/**
 * US-025 / FR-054, FR-055: three ways to pay the same debts, each with its cost and end date —
 * labelled a projection, its assumptions listed under it. The budget comes back through the URL, so
 * the comparison works without any script.
 */
export function PayoffPlanPanel({
  plan,
  budgetInput,
  error,
  currency,
  locale,
  m,
  tr,
}: {
  plan: PayoffPlan;
  budgetInput: string;
  error: string | null;
  currency: string;
  locale: Locale;
  m: Messages['debts']['plan'];
  /** US-082: every projected figure is an estimate, with what it assumes. */
  tr: Messages['treatments'];
}) {
  const money = (minor: string | bigint) => formatMinor(minor.toString(), currency, locale);
  const monthName = (ym: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-01T00:00:00Z`));
  const saved = savingsVsMinimums(plan);

  return (
    <section className="card wide-card payoff-plan" aria-labelledby="payoff-title">
      <div className="card-head">
        <h2 id="payoff-title">{m.title}</h2>
        <Treatment kind="estimate" label={m.projection} />
      </div>
      <p className="hint-text">{m.lead}</p>

      <form method="get" className="payoff-budget">
        <div className="field">
          <label htmlFor="presupuesto">
            {m.budget} ({currency === 'DOP' ? 'RD$' : currency})
          </label>
          <div className="input-row">
            <input id="presupuesto" name="presupuesto" inputMode="decimal" className="num" defaultValue={budgetInput} aria-describedby="presupuesto-help" />
          </div>
          <span id="presupuesto-help" className="hint-text">
            {format(m.budgetHelp, { amount: money(plan.minimumsMinor) })}
          </span>
        </div>
        <button type="submit" className="btn btn-ghost">
          {m.compare}
        </button>
      </form>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}

      <div className="payoff-strategies">
        {plan.strategies.map((s) => (
          <article key={s.strategy} className={`payoff-card ${plan.cheapest === s.strategy ? 'is-cheapest' : ''}`} aria-labelledby={`strategy-${s.strategy}`}>
            <h3 id={`strategy-${s.strategy}`}>
              {m.strategies[s.strategy]}
              {plan.cheapest === s.strategy && <span className="tag tag-blue">{m.cheapest}</span>}
            </h3>
            <p className="hint-text">{m.descriptions[s.strategy]}</p>
            {s.paysOff ? (
              <Estimate label={tr.estimate} basis={format(tr.payoffBasis, { perMonth: money(s.monthlyMinor) })}>
                <dl className="payoff-figures">
                  <div>
                    <dt>{format(m.endsOn, { month: s.endsOn ? monthName(s.endsOn) : '—' })}</dt>
                    <dd>{s.months === 1 ? m.monthsOne : format(m.months, { count: String(s.months) })}</dd>
                  </div>
                  <div>
                    <dt>{format(m.interest, { amount: money(s.totalInterestMinor) })}</dt>
                    <dd>{format(m.total, { amount: money(s.totalPaidMinor) })}</dd>
                  </div>
                </dl>
              </Estimate>
            ) : (
              s.neverPaid.map((n) => (
                <p key={n.debtId} className="budget-over">
                  {format(m.never, { lender: n.lender })}
                </p>
              ))
            )}
            {s.payoffOrder.length > 1 && (
              <p className="hint-text">{format(m.order, { list: s.payoffOrder.map((p) => p.lender).join(' → ') })}</p>
            )}
          </article>
        ))}
      </div>
      {saved !== null && <p className="debt-next">{format(m.saves, { amount: money(saved) })}</p>}

      <details className="payoff-assumptions">
        <summary>{m.assumptionsTitle}</summary>
        <ul>
          {plan.assumptions.map((a) => (
            <li key={a}>{m.assumptions[a as keyof typeof m.assumptions] ?? a}</li>
          ))}
        </ul>
      </details>
    </section>
  );
}
