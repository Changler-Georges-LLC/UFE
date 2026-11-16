import type { Locale } from '@ufe/shared';
import Link from 'next/link';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';
import type { ComingDue } from '@/lib/obligations';

/** US-027: on the home page, what comes due this week — so it can be paid before it is late. */
export function ComingDueCard({
  items,
  lapsedCount,
  today,
  currency,
  locale,
  m,
}: {
  items: ComingDue[];
  lapsedCount: number;
  today: string;
  currency: string;
  locale: Locale;
  m: Messages['obligations']['comingDue'];
}) {
  const money = (minor: string) => formatMinor(minor, currency, locale);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const dates = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const when = (iso: string) => (iso === today ? m.today : iso === tomorrow ? m.tomorrow : dates.format(new Date(`${iso}T00:00:00Z`)));

  return (
    <section className="card wide-card coming-due" aria-labelledby="coming-due-title">
      <div className="card-head">
        <h2 id="coming-due-title">{m.title}</h2>
        <Link href="/compromisos" className="btn btn-ghost btn-small">
          {m.seeAll}
        </Link>
      </div>
      {lapsedCount > 0 && (
        <p className="notice notice-info">
          <Link href="/compromisos">{lapsedCount === 1 ? m.lapsedOne : format(m.lapsed, { count: String(lapsedCount) })}</Link>
        </p>
      )}
      {items.length === 0 ? (
        <p className="hint-text">{m.empty}</p>
      ) : (
        <ul className="entries">
          {items.map((i) => (
            <li key={i.key} className={`entry-row ${i.dueOn === today ? 'is-today' : ''}`}>
              <span className="entry-main">
                <span className="person-name">{i.person ? format(m.owe, { person: i.person }) : i.label}</span>
                <span className="hint-text">{when(i.dueOn)}</span>
              </span>
              <span className="num entry-amount">{money(i.amountMinor)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
