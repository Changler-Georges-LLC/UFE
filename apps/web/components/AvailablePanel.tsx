import type { Locale } from '@ufe/shared';
import Link from 'next/link';
import { type AvailableMoney, HORIZON_PARAM, type Horizon, statedExclusions } from '@/lib/available';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';

const HORIZONS: Horizon[] = ['now', 'month', 'all'];

/**
 * US-016: "Disponible real", "Claridad" style. One answer first — the figure for the chosen horizon —
 * then how it is made: what comes in against what is committed, each part, and everything that
 * qualifies it (period, coverage, confidence, what is left out), one tap from the full breakdown.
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

  // The bar compares what there is with what is already promised away; nothing is drawn when both are zero.
  const abs = (v: string) => (v.startsWith('-') ? BigInt(v.slice(1)) : BigInt(v));
  const plus = money.components.filter((c) => c.sign === 1).reduce((s, c) => s + abs(c.amountMinor), 0n);
  const minus = money.components.filter((c) => c.sign === -1).reduce((s, c) => s + abs(c.amountMinor), 0n);
  const whole = plus + minus;
  const plusShare = whole > 0n ? Number((plus * 1000n) / whole) / 10 : 0;

  return (
    <section className="available-card" aria-labelledby="available-title">
      <div className="available-card-head">
        <div>
          <p className="available-space">{spaceLabel}</p>
          <h1 id="available-title" className="available-card-title">
            {m.label}
          </h1>
        </div>
        <nav className="segmented" aria-label={m.label}>
          {HORIZONS.map((h) => (
            <Link key={h} href={`/inicio?horizonte=${HORIZON_PARAM[h]}`} aria-current={h === money.horizon ? 'page' : undefined}>
              {m.horizons[h]}
            </Link>
          ))}
        </nav>
      </div>

      <div className="available-card-figure">
        {/* AC-03.5: shown as it is, negative included; never clamped to zero. */}
        <p className={`num available-figure ${negative ? 'is-negative' : ''}`} data-label="computed">
          {fmt(money.totalMinor)}
        </p>
        <p className="available-caption">
          {money.horizon === 'month' && money.through ? format(m.captions.month, { date: day(money.through) }) : m.captions[money.horizon]}
        </p>
      </div>

      {whole > 0n && (
        <div className="split-bar split-bar-lg" aria-hidden="true">
          <span style={{ width: `${plusShare}%` }} />
          <span style={{ width: `${100 - plusShare}%` }} />
        </div>
      )}

      <ol className="available-parts" aria-label={m.detailTitle}>
        {money.components.map((c) => (
          <li key={c.key} className={c.connected ? '' : 'is-pending'}>
            <span className="available-part-label">
              <span className={`swatch ${c.sign === 1 ? 'swatch-in' : 'swatch-out'}`} aria-hidden="true" />
              {m.components[c.key]}
            </span>
            {c.connected ? (
              <span className={`available-part-value num ${c.sign === -1 && c.amountMinor !== '0' ? 'is-out' : ''}`}>
                {c.sign === -1 && c.amountMinor !== '0' ? '−' : ''}
                {fmt(c.amountMinor)}
              </span>
            ) : (
              <span className="available-part-note">{m.notConnected}</span>
            )}
          </li>
        ))}
      </ol>

      <div className="available-foot">
        <p className="available-meta">
          <span>{money.through ? format(m.period, { from: day(money.asOf), to: day(money.through) }) : m.periodOpen}</span>
          <span>{format(m.coverage, { count: String(money.coverage.includedAccounts) })}</span>
          {money.confidence.level === 'partial' && <span>{m.partial}</span>}
          {excluded.length > 0 && <span>{format(m.excludedNote, { list: excluded.map((k) => m.excluded[k]).join(', ') })}</span>}
        </p>
        <Link href={`/disponible?horizonte=${HORIZON_PARAM[money.horizon]}`} className="available-detail">
          {m.detail}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 6l6 6-6 6" />
          </svg>
        </Link>
      </div>
    </section>
  );
}
