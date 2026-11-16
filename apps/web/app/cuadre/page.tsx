import Link from 'next/link';
import { redirect } from 'next/navigation';
import { TillCountForm } from '@/components/TillCountForm';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { TillCountView, TillDayView } from '@/lib/till';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-051: the till's day — what the books expect, the count, and any shortfall, the same day. */
export default async function TillPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.till;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const asked = (await searchParams).fecha;
  const date = typeof asked === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked <= today ? asked : today;
  const res = await apiGet<{ till: TillDayView }>(`/v1/spaces/${spaceId}/till?date=${date}`);
  if (!res.ok) redirect('/inicio');
  const till = res.data.till;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const time = (iso: string) => new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { hour: 'numeric', minute: '2-digit', timeZone: space.timezone }).format(new Date(iso));
  const tag = till.status === 'balanced' ? 'tag-blue' : till.status === 'not_counted' ? '' : 'tag-orange';
  const countRow = (c: TillCountView, withDay: boolean) => (
    <li key={c.id} className="entry-row">
      <span className="entry-main">
        <span className="person-name">{withDay ? day(c.date) : time(c.createdAt)}</span>
        <span className="hint-text">{format(t.countRow, { counted: money(c.countedMinor), expected: money(c.expectedMinor) })}</span>
        {c.reason && (
          <span className="hint-text block">
            {m.cashCount.reasons[c.reason]}
            {c.note && ` · ${c.note}`}
          </span>
        )}
      </span>
      <span className={`num entry-amount ${c.varianceMinor.startsWith('-') ? 'budget-over' : ''}`}>{money(c.varianceMinor)}</span>
    </li>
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
      <form className="expected-actions" method="get" aria-label={t.date}>
        <label htmlFor="till-date" className="visually-hidden">
          {t.date}
        </label>
        <div className="input-row">
          <input id="till-date" name="fecha" type="date" max={today} defaultValue={date} />
        </div>
        <button type="submit" className="btn btn-ghost btn-small">
          {t.show}
        </button>
      </form>
      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="till-day-title">
            <div className="card-head">
              <h2 id="till-day-title">{day(till.date)}</h2>
              <span className={`tag ${tag}`}>{t.status[till.status]}</span>
            </div>
            <p className="big-figure num">{money(till.expectedMinor)}</p>
            <p className="hint-text">{t.expected}</p>
            <dl className="income-compare sales-split">
              <div>
                <dt>{t.opening}</dt>
                <dd className="num">{money(till.openingMinor)}</dd>
              </div>
              <div>
                <dt>{t.cashSales}</dt>
                <dd className="num">{money(till.cashSalesMinor)}</dd>
              </div>
              <div>
                <dt>{t.otherIn}</dt>
                <dd className="num">{money(till.otherInMinor)}</dd>
              </div>
              <div>
                <dt>{t.out}</dt>
                <dd className="num">{money(till.outMinor)}</dd>
              </div>
              {till.differencesMinor !== '0' && (
                <div>
                  <dt>{t.differences}</dt>
                  <dd className={`num ${till.differencesMinor.startsWith('-') ? 'budget-over' : ''}`}>{money(till.differencesMinor)}</dd>
                </div>
              )}
            </dl>
            {till.status === 'not_counted' && <p className="hint-text">{t.notCountedHint}</p>}
          </section>
          <section className="card wide-card" aria-labelledby="till-counts-title">
            <h2 id="till-counts-title">{t.countsTitle}</h2>
            {till.counts.length === 0 ? <p className="hint-text">{t.none}</p> : <ul className="entries">{till.counts.map((c) => countRow(c, false))}</ul>}
          </section>
          {/* A run of small shortfalls is easy to miss one day at a time. */}
          <section className="card wide-card" aria-labelledby="till-recent-title">
            <h2 id="till-recent-title">{t.recentTitle}</h2>
            {till.recent.length === 0 ? <p className="hint-text">{t.none}</p> : <ul className="entries">{till.recent.map((c) => countRow(c, true))}</ul>}
          </section>
        </div>
        {/* A count compares with the books now, so it is taken for today only. */}
        {permissions.canPost && date === today && (
          <div className="stack-lg side-stack">
            <TillCountForm
              spaceId={spaceId}
              accountId={till.accountId}
              date={today}
              expectedMinor={till.expectedMinor}
              currency={space.functionalCurrency}
              locale={locale}
              m={t.form}
              reasons={m.cashCount.reasons}
            />
          </div>
        )}
      </div>
    </div>
  );
}
