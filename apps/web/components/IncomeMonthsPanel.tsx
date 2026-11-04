import type { Locale } from '@ufe/shared';
import Link from 'next/link';
import { barScale, type IncomeMonths } from '@/lib/income';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';

/**
 * US-018: this month against a typical one. Regular income and one-offs are drawn apart, the
 * typical month is a line across the bars, and one-offs stay out of the comparison by default
 * (FR-048) — so a good month shows as a good month, not as a raise.
 */
export function IncomeMonthsPanel({
  data,
  currency,
  locale,
  m,
  toggleHref,
}: {
  data: IncomeMonths;
  currency: string;
  locale: Locale;
  m: Messages['income']['months'];
  toggleHref: string;
}) {
  const money = (minor: string) => formatMinor(minor, currency, locale);
  const short = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { month: 'short', timeZone: 'UTC' });
  const long = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const label = (month: string, f: Intl.DateTimeFormat) => f.format(new Date(`${month}-01T00:00:00Z`));
  const { bars, typical } = barScale(data.months, data.typical.medianMinor);
  const current = data.months[data.months.length - 1]!;
  const vs = data.thisMonth.vsTypicalMinor === null ? null : BigInt(data.thisMonth.vsTypicalMinor);
  const abs = (v: bigint) => (v < 0n ? -v : v).toString();

  return (
    <section className="card wide-card income-months" aria-labelledby="months-title">
      <div className="card-head">
        <h2 id="months-title">{m.title}</h2>
        <Link href={toggleHref} className="btn btn-ghost btn-small" aria-pressed={data.includesNonRecurring}>
          {data.includesNonRecurring ? m.exclude : m.include}
        </Link>
      </div>
      <p className="hint-text">{data.includesNonRecurring ? m.withOneOff : m.withoutOneOff}</p>

      <dl className="income-compare">
        <div>
          <dt>{m.thisMonth}</dt>
          <dd className="num">{money(data.thisMonth.minor)}</dd>
        </div>
        <div>
          <dt>{m.typical}</dt>
          <dd className="num">{data.typical.medianMinor ? money(data.typical.medianMinor) : '—'}</dd>
        </div>
      </dl>
      {vs !== null && (
        <p className={`income-vs ${vs < 0n ? 'is-below' : vs > 0n ? 'is-above' : ''}`}>
          {vs === 0n ? m.same : format(vs > 0n ? m.above : m.below, { amount: money(abs(vs)) })}
        </p>
      )}
      {!data.includesNonRecurring && current.nonRecurringMinor !== '0' && (
        <p className="hint-text">{format(m.oneOffThisMonth, { amount: money(current.nonRecurringMinor) })}</p>
      )}

      <div className="income-chart" aria-hidden="true">
        {typical !== null && (
          <div className="income-plot">
            <div className="income-typical" style={{ bottom: `${typical}%` }} />
          </div>
        )}
        {data.months.map((mo, i) => (
          <div key={mo.month} className={`income-bar ${mo.inProgress ? 'is-current' : ''}`}>
            <div className="income-stack">
              <span className="bar-oneoff" style={{ height: `${bars[i]!.oneOff}%` }} />
              <span className="bar-regular" style={{ height: `${bars[i]!.regular}%` }} />
            </div>
            <span className="income-month">{label(mo.month, short)}</span>
          </div>
        ))}
      </div>
      {/* The same figures as text, for screen readers and for anyone who wants the numbers. */}
      <ul className="visually-hidden">
        {data.months.map((mo) => (
          <li key={mo.month}>
            {format(m.barLabel, {
              month: `${label(mo.month, long)}${mo.inProgress ? ` (${m.inProgress})` : ''}`,
              regular: money(mo.recurringMinor),
              oneOff: money(mo.nonRecurringMinor),
            })}
          </li>
        ))}
      </ul>
      <ul className="income-legend">
        <li>
          <span className="swatch swatch-regular" />
          {m.legendRegular}
        </li>
        <li>
          <span className="swatch swatch-oneoff" />
          {m.legendOneOff}
        </li>
        {typical !== null && (
          <li>
            <span className="swatch swatch-typical" />
            {m.legendTypical}
          </li>
        )}
      </ul>
      <p className="hint-text">
        {data.typical.reason === 'not_enough_history'
          ? format(m.notEnough, { count: String(data.typical.monthsConsidered) })
          : format(m.basis, { count: String(data.typical.monthsConsidered) })}
      </p>
    </section>
  );
}
