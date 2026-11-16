import type { Locale } from '@ufe/shared';
import { canRender, type Forecast, linePoints } from '@/lib/forecast';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';

type M = Messages['forecast'];

/**
 * FR-291, FR-292, AC-29.1, AC-29.2: a projection, drawn only with its baseline beside it — the line and the
 * table both carry the two series. Handed a projection without a baseline, it refuses to draw anything.
 */
export function ProjectionView({ forecast, currency, locale, monthLabel, m }: { forecast: Pick<Forecast, 'months' | 'baseline' | 'projection'>; currency: string; locale: Locale; monthLabel: (m: string) => string; m: M }) {
  if (!canRender(forecast)) {
    // FR-298: a withdrawn forecast leaves the baseline on its own; with no baseline, nothing is drawn at all.
    return forecast.baseline ? <BaselineView baseline={forecast.baseline} months={forecast.months} currency={currency} locale={locale} monthLabel={monthLabel} m={m} /> : <p className="notice notice-info">{m.noBaseline}</p>;
  }
  const { baseline, projection, months } = forecast;
  const all = [...baseline.series, ...projection.series].map(BigInt);
  const min = all.reduce((a, b) => (b < a ? b : a));
  const max = all.reduce((a, b) => (b > a ? b : a));
  const money = (minor: string) => formatMinor(minor, currency, locale);
  return (
    <div className="stack">
      <svg viewBox="-8 -8 336 136" role="img" aria-label={m.chartLabel} className="forecast-chart">
        <polyline points={linePoints(baseline.series, min, max, 320, 120)} fill="none" stroke="var(--muted)" strokeWidth="2" strokeDasharray="6 5" />
        <polyline points={linePoints(projection.series, min, max, 320, 120)} fill="none" stroke="var(--blue)" strokeWidth="3" />
      </svg>
      <p className="hint-text">
        <span className="legend-dash" aria-hidden="true" /> {m.baseline} · <span className="legend-solid" aria-hidden="true" /> {m.projection}
      </p>
      <ul className="entries">
        {months.map((month, i) => {
          const diff = BigInt(projection.series[i]!) - BigInt(baseline.series[i]!);
          return (
            <li key={month} className="entry-row">
              <span className="entry-main">
                <span className="person-name">{monthLabel(month)}</span>
                <span className="hint-text">
                  {m.baselineCol}: {money(baseline.series[i]!)} · {m.difference}: {diff >= 0n ? '+' : ''}
                  {money(diff.toString())}
                </span>
              </span>
              <span className="num entry-amount">{money(projection.series[i]!)}</span>
            </li>
          );
        })}
      </ul>
      <p className="hint-text">{format(m.baselineMethod, { change: money(baseline.monthlyChangeMinor), from: monthLabel(baseline.monthsUsed[0]!), to: monthLabel(baseline.monthsUsed.at(-1)!) })}</p>
    </div>
  );
}

/** US-126 / FR-298, AC-29.1: the baseline alone — what is shown when the forecast has been withdrawn. */
export function BaselineView({ baseline, months, currency, locale, monthLabel, m }: { baseline: NonNullable<Forecast['baseline']>; months: string[]; currency: string; locale: Locale; monthLabel: (m: string) => string; m: M }) {
  const all = baseline.series.map(BigInt);
  const min = all.reduce((a, b) => (b < a ? b : a));
  const max = all.reduce((a, b) => (b > a ? b : a));
  const money = (minor: string) => formatMinor(minor, currency, locale);
  return (
    <div className="stack">
      <svg viewBox="-8 -8 336 136" role="img" aria-label={m.baselineChartLabel} className="forecast-chart">
        <polyline points={linePoints(baseline.series, min, max, 320, 120)} fill="none" stroke="var(--muted)" strokeWidth="2" strokeDasharray="6 5" />
      </svg>
      <ul className="entries">
        {months.map((month, i) => (
          <li key={month} className="entry-row">
            <span className="entry-main">
              <span className="person-name">{monthLabel(month)}</span>
              <span className="hint-text">{m.baselineCol}</span>
            </span>
            <span className="num entry-amount">{money(baseline.series[i]!)}</span>
          </li>
        ))}
      </ul>
      <p className="hint-text">{format(m.baselineMethod, { change: money(baseline.monthlyChangeMinor), from: monthLabel(baseline.monthsUsed[0]!), to: monthLabel(baseline.monthsUsed.at(-1)!) })}</p>
    </div>
  );
}

/** US-126: month by month, what happened, what the line said and what the forecast said — and the average miss of each. */
export function TrackRecord({ evaluation, currency, locale, monthLabel, m }: { evaluation: Forecast['evaluation']; currency: string; locale: Locale; monthLabel: (m: string) => string; m: M }) {
  const money = (minor: string) => formatMinor(minor, currency, locale);
  if (evaluation.months.length === 0) return <p className="hint-text">{m.trackEmpty}</p>;
  return (
    <div className="stack">
      <ul className="entries">
        {evaluation.months.map((t) => (
          <li key={t.month} className="entry-row">
            <span className="entry-main">
              <span className="person-name">{monthLabel(t.month)}</span>
              <span className="hint-text">{format(m.trackRow, { actual: money(t.actualMinor), baseline: money(t.baselineMinor), forecast: money(t.forecastMinor) })}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="hint-text">{format(m.trackErrors, { forecast: money(evaluation.forecastErrorMinor!), baseline: money(evaluation.baselineErrorMinor!) })}</p>
    </div>
  );
}
