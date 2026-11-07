import Link from 'next/link';
import { redirect } from 'next/navigation';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { previousMonth, type RolloverView } from '@/lib/periods';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/** US-052 / FR-105: what a month opened with, what moved, and what it carries into the next. */
export default async function RolloverPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.rollover;
  const detail = await apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  const asked = (await searchParams).mes;
  const month = typeof asked === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : undefined;
  const res = await apiGet<{ rollover: RolloverView }>(`/v1/spaces/${spaceId}/periods/rollover${month ? `?month=${month}` : ''}`);
  if (!res.ok) redirect('/traspaso');
  const r = res.data.rollover;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const tag = locale === 'es' ? 'es-DO' : locale;
  const monthName = (ym: string) => new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-01T00:00:00Z`));
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <nav className="expected-actions" aria-label={t.title}>
        <Link href={`/traspaso?mes=${previousMonth(r.month)}`} className="btn btn-ghost btn-small">
          {format(t.previous, { month: monthName(previousMonth(r.month)) })}
        </Link>
        {r.complete && (
          <Link href={`/traspaso?mes=${r.nextMonth}`} className="btn btn-ghost btn-small">
            {format(t.next, { month: monthName(r.nextMonth) })}
          </Link>
        )}
      </nav>
      <div className="stack-lg">
        <section className="card wide-card" aria-labelledby="position-title">
          <h2 id="position-title">{monthName(r.month)}</h2>
          <p className="hint-text">{r.complete ? format(t.complete, { start: day(r.openingOn), end: day(r.closingOn) }) : format(t.running, { date: day(r.closingOn) })}</p>
          <dl className="income-compare">
            <div>
              <dt>{t.opening}</dt>
              <dd className="num">{money(r.position.openingMinor)}</dd>
            </div>
            <div>
              <dt>{format(t.carried, { month: monthName(r.nextMonth) })}</dt>
              <dd className="num">{money(r.position.closingMinor)}</dd>
            </div>
          </dl>
          <p className="hint-text">
            {t.position}: {t.positionHelp}
          </p>
          <p className={`hint-text ${r.resultMinor.startsWith('-') ? 'budget-over' : ''}`}>
            {t.resultLabel} <span className="num nowrap">{money(r.resultMinor)}</span>
          </p>
        </section>
        <section className="card wide-card" aria-labelledby="groups-title">
          <h2 id="groups-title">{t.groupsTitle}</h2>
          <ul className="entries">
            {r.carry.map((c) => (
              <li key={c.group} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{t.groups[c.group]}</span>
                  <span className="hint-text">
                    {t.opening} {money(c.openingMinor)}
                  </span>
                </span>
                <span className="num entry-amount">{money(c.closingMinor)}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="card wide-card" aria-labelledby="accounts-title">
          <h2 id="accounts-title">{t.accountsTitle}</h2>
          <ul className="entries">
            {r.accounts.map((a) => (
              <li key={a.id} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{accountName(a, m.accountNames)}</span>
                  <span className="hint-text">
                    {t.groups[a.group]} · {t.opening} {money(a.openingMinor)} · {t.movement} {money(a.movementMinor)}
                  </span>
                </span>
                <span className="num entry-amount">{money(a.closingMinor)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
