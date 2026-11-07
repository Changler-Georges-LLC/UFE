import Link from 'next/link';
import { redirect } from 'next/navigation';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { type MonthSummary, previousMonth } from '@/lib/periods';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/** US-053 / FR-106, FR-107: the month in one view, on any day — and saving kept apart from earning. */
export default async function MonthSummaryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.monthSummary;
  const detail = await apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  const asked = (await searchParams).mes;
  const month = typeof asked === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : undefined;
  const res = await apiGet<{ summary: MonthSummary }>(`/v1/spaces/${spaceId}/periods/summary${month ? `?month=${month}` : ''}`);
  if (!res.ok) redirect('/resumen');
  const s = res.data.summary;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const tag = locale === 'es' ? 'es-DO' : locale;
  const monthName = (ym: string) => new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-01T00:00:00Z`));
  const change = BigInt(s.debt.changeMinor);
  const abs = (change < 0n ? -change : change).toString();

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
        <Link href={`/resumen?mes=${previousMonth(s.month)}`} className="btn btn-ghost btn-small">
          {format(t.previous, { month: monthName(previousMonth(s.month)) })}
        </Link>
        {s.complete && (
          <Link href={`/resumen?mes=${s.nextMonth}`} className="btn btn-ghost btn-small">
            {format(t.next, { month: monthName(s.nextMonth) })}
          </Link>
        )}
      </nav>
      <div className="stack-lg">
        <section className="card wide-card" aria-labelledby="summary-title">
          <h2 id="summary-title">{monthName(s.month)}</h2>
          <p className="hint-text">{s.complete ? t.complete : format(t.running, { day: String(s.daysElapsed), days: String(s.daysInMonth) })}</p>
          <dl className="income-compare">
            <div>
              <dt>{t.income}</dt>
              <dd className="num">{money(s.incomeMinor)}</dd>
            </div>
            <div>
              <dt>{t.spending}</dt>
              <dd className="num">{money(s.spendingMinor)}</dd>
            </div>
          </dl>
          <p className={`hint-text ${s.earnedMinor.startsWith('-') ? 'budget-over' : ''}`}>
            {t.earned}: <span className="num nowrap">{money(s.earnedMinor)}</span>
          </p>
        </section>
        {/* FR-107: setting money aside moves it; it is not income. */}
        <section className="card wide-card" aria-labelledby="savings-title">
          <h2 id="savings-title">{t.savingsTitle}</h2>
          <p className="big-figure num">{money(s.savings.netMinor)}</p>
          <p className="hint-text">
            {t.savingsIn} <span className="num nowrap">{money(s.savings.movedInMinor)}</span> · {t.savingsOut}{' '}
            <span className="num nowrap">{money(s.savings.movedOutMinor)}</span>
          </p>
          <p className="hint-text">{t.savingsHelp}</p>
        </section>
        <section className="card wide-card" aria-labelledby="debt-title">
          <h2 id="debt-title">{t.debtTitle}</h2>
          <dl className="income-compare">
            <div>
              <dt>{t.debtOpening}</dt>
              <dd className="num">{money(s.debt.openingMinor)}</dd>
            </div>
            <div>
              <dt>{t.debtClosing}</dt>
              <dd className="num">{money(s.debt.closingMinor)}</dd>
            </div>
          </dl>
          <p className={`hint-text ${change > 0n ? 'budget-over' : ''}`}>
            {change > 0n ? format(t.debtUp, { amount: money(abs) }) : change < 0n ? format(t.debtDown, { amount: money(abs) }) : t.debtSame}
          </p>
          <p className="hint-text">
            {t.debtBorrowed} <span className="num nowrap">{money(s.debt.borrowedMinor)}</span> · {t.debtRepaid}{' '}
            <span className="num nowrap">{money(s.debt.repaidMinor)}</span>
          </p>
        </section>
        <section className="card wide-card" aria-labelledby="carry-title">
          <div className="card-head">
            <h2 id="carry-title">{t.carryTitle}</h2>
            <Link href={`/traspaso?mes=${s.month}`} className="btn btn-ghost btn-small">
              {t.carryLink}
            </Link>
          </div>
          <ul className="entries">
            {s.carry.map((c) => (
              <li key={c.group} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{m.rollover.groups[c.group]}</span>
                  <span className="hint-text">
                    {m.rollover.opening} {money(c.openingMinor)}
                  </span>
                </span>
                <span className="num entry-amount">{money(c.closingMinor)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
