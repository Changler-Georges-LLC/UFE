import type { Locale } from '@ufe/shared';
import Link from 'next/link';
import { type AvailableMoney, HORIZON_PARAM, type Horizon, statedExclusions } from '@/lib/available';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';

const HORIZONS: Horizon[] = ['now', 'month', 'all'];

/**
 * US-016: "Disponible real" as the mockup draws it. The figure, its horizon, the equation that
 * makes it, and everything that qualifies it (period, coverage, confidence, what is left out).
 */
export function AvailablePanel({
  money,
  spaceLabel,
  locale,
  m,
}: {
  money: AvailableMoney;
  spaceLabel: string;
  locale: Locale;
  m: Messages['available'];
}) {
  const fmt = (minor: string) => formatMinor(minor, money.currency, locale);
  const dates = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const day = (iso: string) => dates.format(new Date(`${iso}T00:00:00Z`));
  const excluded = statedExclusions(money);
  const negative = money.totalMinor.startsWith('-');

  return (
    <section className="hero space-hero available" aria-labelledby="available-title">
      <svg className="hero-rings" viewBox="0 0 560 560" aria-hidden="true">
        <circle cx="280" cy="280" r="270" fill="none" stroke="#2346D8" />
        <circle cx="280" cy="280" r="215" fill="none" stroke="#2346D8" />
        <circle cx="280" cy="280" r="160" fill="none" stroke="#2346D8" />
        <circle cx="280" cy="280" r="105" fill="none" stroke="#FF9B6A" />
      </svg>

      <div className="available-head">
        <div>
          <p className="eyebrow">{spaceLabel}</p>
          <h1 id="available-title" className="available-label">
            {m.label} · {m.horizons[money.horizon].toLowerCase()}
          </h1>
        </div>
        <nav className="horizon-tabs" aria-label={m.label}>
          {HORIZONS.map((h) => (
            <Link key={h} href={`/inicio?horizonte=${HORIZON_PARAM[h]}`} aria-current={h === money.horizon ? 'page' : undefined}>
              {m.horizons[h]}
            </Link>
          ))}
        </nav>
      </div>

      {/* AC-03.5: shown as it is, negative included; never clamped to zero. */}
      <p className={`num available-figure ${negative ? 'is-negative' : ''}`} data-label="computed">{fmt(money.totalMinor)}</p>
      <p className="lead">
        {money.horizon === 'month' && money.through ? format(m.captions.month, { date: day(money.through) }) : m.captions[money.horizon]}
      </p>

      <ol className="equation" aria-label={m.detailTitle}>
        {money.components.map((c, i) => (
          <li key={c.key} className={c.connected ? '' : 'is-pending'}>
            {i > 0 && (
              <span className="op" aria-hidden="true">
                {c.sign === 1 ? '+' : '−'}
              </span>
            )}
            <span className="term">
              <span className="term-label">{m.components[c.key]}</span>
              <span className="term-value num">{fmt(c.amountMinor)}</span>
              {!c.connected && <span className="term-note">{m.notConnected}</span>}
            </span>
          </li>
        ))}
        <li className="equals">
          <span className="op" aria-hidden="true">
            =
          </span>
          <span className="term">
            <span className="term-label">{m.label}</span>
            <span className="term-value num">{fmt(money.totalMinor)}</span>
          </span>
        </li>
      </ol>

      <p className="available-meta">
        <span>
          {money.through ? format(m.period, { from: day(money.asOf), to: day(money.through) }) : m.periodOpen}
        </span>
        <span>{format(m.coverage, { count: String(money.coverage.includedAccounts) })}</span>
        {money.confidence.level === 'partial' && <span>{m.partial}</span>}
        {excluded.length > 0 && (
          <span>{format(m.excludedNote, { list: excluded.map((k) => m.excluded[k]).join(', ') })}</span>
        )}
      </p>

      <Link href={`/disponible?horizonte=${HORIZON_PARAM[money.horizon]}`} className="btn btn-on-dark hero-link">
        {m.detail}
      </Link>
    </section>
  );
}
