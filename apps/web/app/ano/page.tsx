import Link from 'next/link';
import { redirect } from 'next/navigation';
import { FiscalYearForm } from '@/components/FiscalYearForm';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { Comparison, YearReview } from '@/lib/periods';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/** US-057 / FR-113, FR-115–FR-118: the fiscal year so far — its coverage named, its gaps never counted as zero, no score. */
export default async function YearPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.yearReview;
  const detail = await apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  const res = await apiGet<{ review: YearReview }>(`/v1/spaces/${spaceId}/periods/year`);
  if (!res.ok) redirect('/inicio');
  const r = res.data.review;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const monthName = (ym: string) => new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-01T00:00:00Z`));
  const next = (ym: string) => {
    const [y, mo] = ym.split('-').map(Number) as [number, number];
    return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  };
  // Three or more months in an unbroken run read as a range; a scattered few are named one by one.
  const list = (months: string[]) =>
    months.length >= 3 && months.every((mo, i) => i === 0 || next(months[i - 1]!) === mo)
      ? format(t.monthRange, { from: monthName(months[0]!), to: monthName(months.at(-1)!) })
      : new Intl.ListFormat(tag, { type: 'conjunction' }).format(months.map(monthName));

  const c = t.comparisons;
  // FR-114: a comparison only where both sides are in the record; otherwise the reason, never a made-up zero.
  const comparison = (id: string, title: string, cmp: Comparison, single: boolean) => (
    <section className="card wide-card" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {!cmp.available || !cmp.current || !cmp.prior || !cmp.change ? (
        <p className="hint-text">{c.absent[cmp.reason!]}</p>
      ) : (
        <>
          <p className="hint-text">
            {single
              ? format(c.compared, { current: monthName(cmp.months[0]!.current), prior: monthName(cmp.months[0]!.prior) })
              : format(c.comparedMany, { count: String(cmp.months.length) })}
          </p>
          <ul className="entries">
            {(['incomeMinor', 'spendingMinor', 'earnedMinor'] as const).map((k) => (
              <li key={k} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{k === 'incomeMinor' ? t.income : k === 'spendingMinor' ? t.spending : t.earned}</span>
                  <span className="hint-text">
                    {c.now} {money(cmp.current![k])} · {c.before} {money(cmp.prior![k])}
                  </span>
                </span>
                <span className="num entry-amount">
                  <span className="hint-text block">{c.change}</span>
                  {/* An increase is marked as one, so a change never reads as a balance. */}
                  {`${BigInt(cmp.change![k]) > 0n ? '+' : ''}${money(cmp.change![k])}`}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {/* FR-116: a gap degrades the comparison visibly — the left-out months are named. */}
      {cmp.excluded.map((x) => (
        <p key={x.month} className="hint-text budget-over">
          {format(c.excluded, { month: monthName(x.month), counterpart: monthName(x.counterpart), why: c.why[x.reason] })}
        </p>
      ))}
    </section>
  );

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="year-title">
            <h2 id="year-title">{t.totals}</h2>
            {/* FR-115: the period, the coverage in complete months, and the confidence, every time. */}
            <p className="hint-text">{format(t.period, { start: day(r.period.fiscalYearStart), end: day(r.period.asOf) })}</p>
            {!r.available && <p className="notice">{t.unavailable}</p>}
            <p className="hint-text">
              {format(t.coverage, { count: String(r.coverage.completeMonths), total: String(r.coverage.monthsInPeriod) })} {t.confidence[r.confidence.level]}
            </p>
            {r.coverage.missing.length > 0 && <p className="hint-text budget-over">{format(t.missing, { months: list(r.coverage.missing) })}</p>}
            {r.coverage.beforeRecord.length > 0 && r.coverage.recordStartsOn && (
              <p className="hint-text">{format(t.beforeRecord, { date: day(r.coverage.recordStartsOn), months: list(r.coverage.beforeRecord) })}</p>
            )}
            <dl className="income-compare">
              <div>
                <dt>{t.income}</dt>
                <dd className="num">{money(r.totals.incomeMinor)}</dd>
              </div>
              <div>
                <dt>{t.spending}</dt>
                <dd className="num">{money(r.totals.spendingMinor)}</dd>
              </div>
            </dl>
            <p className={`hint-text ${r.totals.earnedMinor.startsWith('-') ? 'budget-over' : ''}`}>
              {t.earned}: <span className="num nowrap">{money(r.totals.earnedMinor)}</span>
            </p>
            {r.monthlyAverage && (
              <p className="hint-text">
                {t.average}: {t.income} <span className="num nowrap">{money(r.monthlyAverage.incomeMinor)}</span> · {t.spending}{' '}
                <span className="num nowrap">{money(r.monthlyAverage.spendingMinor)}</span>
              </p>
            )}
          </section>
          {comparison('prior-title', c.priorTitle, r.comparisons.priorPeriod, true)}
          {comparison('last-year-title', c.lastYearTitle, r.comparisons.lastYear, false)}
          <section className="card wide-card" aria-labelledby="months-title">
            <h2 id="months-title">{t.monthsTitle}</h2>
            <ul className="entries">
              {r.months.map((mo) => (
                <li key={mo.month} className="entry-row">
                  <span className="entry-main">
                    <Link href={`/resumen?mes=${mo.month}`} className="person-name">
                      {monthName(mo.month)}
                    </Link>
                    <span className={`hint-text ${mo.state === 'missing' ? 'budget-over' : ''}`}>
                      {t.states[mo.state]}
                      {mo.incomeMinor !== null && ` · ${t.income} ${money(mo.incomeMinor)} · ${t.spending} ${money(mo.spendingMinor!)}`}
                    </span>
                  </span>
                  {/* A missing month has no figure: a dash, never RD$0.00. */}
                  <span className="num entry-amount">{mo.earnedMinor === null ? '—' : money(mo.earnedMinor)}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
        {space.kind === 'business' && (
          <div className="stack-lg side-stack">
            <FiscalYearForm spaceId={spaceId} startMonth={r.period.fiscalYearStartMonth} m={t} />
          </div>
        )}
      </div>
    </div>
  );
}
