import Link from 'next/link';
import { redirect } from 'next/navigation';
import { MarkDone } from '@/components/ObligationCompletion';
import { format, type Messages, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import type { CalendarEntry, TaxCalendar } from '@/lib/tax-profile';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * E17 / US-088: the year's tax obligations — what the confirmed profile carries, each with its statutory
 * date, the rule row, version and effective period behind it (FR-179), and apart from it the date the
 * product suggests having it ready (FR-181).
 */
export default async function TaxCalendarPage({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const t = MESSAGES[locale].taxCalendar;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const thisYear = Number(new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone, year: 'numeric' }).format(new Date()));
  const asked = Number((await searchParams).year);
  const year = Number.isInteger(asked) && asked >= 2000 && asked <= 2100 ? asked : thisYear;
  const head = (
    <div className="page-head">
      <Link href="/inicio" className="back-link">
        {t.back}
      </Link>
      <h1>{format(t.title, { year: String(year) })}</h1>
      <p className="hint-text">{t.lead}</p>
    </div>
  );
  if (space.kind !== 'business') {
    return (
      <div className="dash">
        {head}
        <p className="notice notice-info">{t.businessOnly}</p>
      </div>
    );
  }
  const res = await apiGet<{ calendar: TaxCalendar }>(`/v1/spaces/${spaceId}/tax-calendar?year=${year}`);
  if (!res.ok) redirect('/inicio');
  const c = res.data.calendar;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const plain = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const monthName = (ym: string) => new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-01T00:00:00Z`));
  const byMonth = new Map<string, CalendarEntry[]>();
  for (const e of c.entries) byMonth.set(e.dueOn.slice(0, 7), [...(byMonth.get(e.dueOn.slice(0, 7)) ?? []), e]);
  const unsigned = c.entries.some((e) => !e.rule.signed);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());

  return (
    <div className="dash">
      {head}
      <p className="settle-actions">
        <Link href={`/calendario-fiscal?year=${year - 1}`} className="btn btn-ghost btn-small">
          {format(t.prev, { year: String(year - 1) })}
        </Link>
        <Link href={`/calendario-fiscal?year=${year + 1}`} className="btn btn-ghost btn-small">
          {format(t.next, { year: String(year + 1) })}
        </Link>
        <Link href="/calendario-fiscal/saldos-a-favor" className="btn btn-ghost btn-small">
          {MESSAGES[locale].taxClaims.link}
        </Link>
      </p>
      {unsigned && (
        <p className="notice notice-error" role="note">
          {t.unsigned}
        </p>
      )}
      {c.entries.length === 0 && c.withoutProfile.length > 0 ? (
        <p className="notice notice-info" role="note">
          {t.noProfile} <Link href="/perfil-fiscal">{t.profileLink}</Link>
        </p>
      ) : (
        c.withoutProfile.length > 0 && (
          <p className="notice notice-info" role="note">
            {format(t.withoutProfile, { periods: c.withoutProfile.join(', ') })} <Link href="/perfil-fiscal">{t.profileLink}</Link>
          </p>
        )
      )}
      {c.notCovered.length > 0 && <p className="notice notice-info">{t.notCovered}</p>}
      {c.withoutRules.length > 0 && <p className="notice notice-error">{format(t.withoutRules, { periods: c.withoutRules.join(', ') })}</p>}
      {c.entries.length === 0 && c.withoutProfile.length === 0 && <p className="hint-text">{format(t.none, { year: String(year) })}</p>}
      <div className="stack-lg">
        {[...byMonth.entries()].map(([ym, list]) => (
          <section key={ym} className="card wide-card" aria-labelledby={`m-${ym}`}>
            <h2 id={`m-${ym}`} className="subhead">
              {monthName(ym)}
            </h2>
            <ul className="tax-steps">
              {list.map((e) => (
                <Entry key={`${e.obligation}-${e.period.label}`} e={e} t={t} day={day} plain={plain} monthName={monthName} openEstimate={MESSAGES[locale].taxEstimate.open} action={permissions.canPost && !e.completion ? <MarkDone spaceId={spaceId} obligation={e.obligation} period={e.period.label} today={today} m={t.completion} /> : null} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function Entry({ e, t, day, plain, monthName, openEstimate, action }: { e: CalendarEntry; t: Messages['taxCalendar']; openEstimate: string; action: React.ReactNode; day: (iso: string) => string; plain: (iso: string) => string; monthName: (ym: string) => string }) {
  const period =
    e.period.kind === 'month'
      ? format(t.periodMonth, { period: monthName(e.period.label) })
      : e.period.kind === 'year'
        ? format(t.periodYear, { year: e.period.label })
        : format(t.periodFiscal, { from: plain(e.period.from), to: plain(e.period.to) });
  return (
    <li className="stack">
      <span className="card-head">
        <span className="person-name">{t.obligations[e.obligation]}</span>
        <span className={`tag ${e.status === 'upcoming' ? 'tag-orange' : ''}`}>{t[e.status]}</span>
      </span>
      {e.completion && (
        <span className="notice notice-info" role="note">
          {format(t.completion.reported, { date: day(e.completion.completedOn) })}
          {e.completion.note ? ` · ${e.completion.note}` : ''}
        </span>
      )}
      <span className="hint-text">{period}</span>
      <span>{format(t.due, { date: day(e.dueOn) })}</span>
      {e.moved && <span className="hint-text">{format(t.moved, { date: day(e.statutoryOn), reason: t.reasons[e.moved.reason] })}</span>}
      <span className="hint-text">{format(t.prepare, { date: day(e.prepareBy) })}</span>
      <span className="hint-text">
        {format(t.rule, { title: e.rule.title, version: String(e.rule.version), from: plain(e.rule.effectiveFrom), to: e.rule.effectiveTo ? format(t.ruleTo, { to: plain(e.rule.effectiveTo) }) : '' })}{' '}
        <Link href={`/reglas/${e.rule.id}`}>{t.ruleOpen}</Link>
      </span>
      {e.obligation === 'it1' && (
        <span>
          <Link href={`/calendario-fiscal/it1/${e.period.label}`}>{openEstimate}</Link>
        </span>
      )}
      {action}
      {e.rule.sources.map((s, i) => (
        <span key={i} className="hint-text">
          {s.url ? (
            <a href={s.url} target="_blank" rel="noreferrer">
              {format(t.source, { authority: s.authority, document: s.documentRef })}
            </a>
          ) : (
            format(t.source, { authority: s.authority, document: s.documentRef })
          )}{' '}
          <span className={`tag ${s.confidence === 'official' ? 'tag-green' : 'tag-orange'}`}>{t.confidence[s.confidence]}</span>
        </span>
      ))}
    </li>
  );
}
