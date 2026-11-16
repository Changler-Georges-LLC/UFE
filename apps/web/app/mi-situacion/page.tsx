import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { change, POSITION_RECORD_AT, POSITION_SECTIONS, type PositionView, sinceParam } from '@/lib/position';
import { apiGet, getCurrentSession } from '@/lib/session.server';

type Key = (typeof POSITION_SECTIONS)[number];

const EXPLAINED: Partial<Record<Key, string>> = { liquidity: 'liquidity', netWorth: 'net_worth', resilience: 'resilience' };

const dayBefore = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * E30 / US-129 / FR-302–FR-305, AC-30.3, AC-30.4: the whole position in five sections, each broken into
 * what makes it up, beside the person's own position on an earlier day. A section with nothing behind it
 * is shown as missing, with where to record it. The page describes; it does not grade.
 */
export default async function PositionPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.position;
  const q = await searchParams;
  const since = sinceParam(q.desde);
  let res = await apiGet<PositionView>(`/v1/spaces/${spaceId}/position${since ? `?since=${since}` : ''}`);
  const sinceRefused = since !== null && !res.ok;
  if (sinceRefused) res = await apiGet<PositionView>(`/v1/spaces/${spaceId}/position`);
  if (!res.ok) redirect('/inicio');
  const v = res.data;
  const money = (minor: string, currency = v.currency) => formatMinor(minor, currency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const months = (value: string) => new Intl.NumberFormat(locale === 'es' ? 'es-DO' : locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Number(value));
  const signed = (d: bigint) => `${d > 0n ? '+' : d < 0n ? '−' : ''}${money((d < 0n ? -d : d).toString())}`;
  const sinceLine = (now: string, then: string) => format(t.since, { change: signed(change(now, then)), then: money(then), date: day(v.since) });

  const section = (key: Key, body: ReactNode) => {
    const s = v[key];
    return (
      <section key={key} className="card wide-card" aria-labelledby={`${key}-title`}>
        <div className="card-head">
          <h2 id={`${key}-title`}>{t.sections[key]}</h2>
          {s.status !== 'shown' && <span className={`tag ${s.status === 'missing' ? 'tag-orange' : 'tag-blue'}`}>{t.status[s.status]}</span>}
        </div>
        <p className="hint-text">{t.about[key]}</p>
        {s.status === 'missing' ? (
          <>
            <p>{t.missing[s.missing as keyof typeof t.missing]}</p>
            <Link href={POSITION_RECORD_AT[key]} className="btn btn-ghost btn-small">
              {t.recordAt[key]}
            </Link>
          </>
        ) : (
          <>
            {body}
            {/* E32 / US-132: the same figure, explained from its records by the assistant. */}
            {EXPLAINED[key] && (
              <Link href={`/asistente?cifra=${EXPLAINED[key]}`} className="btn btn-ghost btn-small">
                {m.assistant.explainLink}
              </Link>
            )}
          </>
        )}
      </section>
    );
  };

  const { liquidity: l, netWorth: n, protection: p, resilience: r, longTerm: lt } = v;
  const bodies: Record<Key, ReactNode> = {
    liquidity: (
      <>
        <p className="net-worth-figure num">{money(l.totalMinor)}</p>
        <p className="hint-text">{sinceLine(l.totalMinor, l.then.totalMinor)}</p>
        <ul className="entries">
          {l.accounts.map((a) => (
            <li key={a.id} className="entry-row">
              <span className="entry-main">
                <span className="person-name">{accountName(a, m.accountNames)}</span>
              </span>
              <span className="num entry-amount">{money(a.balanceMinor)}</span>
            </li>
          ))}
        </ul>
        {l.cardsOwedMinor !== '0' && <p className="hint-text">{format(t.cardsOwed, { amount: money(l.cardsOwedMinor) })}</p>}
      </>
    ),
    netWorth: (
      <>
        <p className="net-worth-figure num">{money(n.netMinor)}</p>
        <p className="hint-text">{sinceLine(n.netMinor, n.then.netMinor)}</p>
        <ul className="entries">
          {(
            [
              [t.parts.money, n.parts.moneyMinor],
              [t.parts.otherAccounts, n.parts.otherAccountsMinor],
              [t.parts.register, n.parts.registerMinor],
              [t.parts.liabilities, n.liabilitiesMinor === '0' ? '0' : `-${n.liabilitiesMinor}`],
            ] as const
          ).map(([label, amount]) => (
            <li key={label} className="entry-row">
              <span className="entry-main">
                <span className="person-name">{label}</span>
              </span>
              <span className="num entry-amount">{money(amount)}</span>
            </li>
          ))}
        </ul>
        {/* AC-30.4: an asset with no value is a gap, named — not a zero. */}
        {n.unvalued.length > 0 && (
          <div className="notice notice-error">
            <p>{n.unvalued.length === 1 ? t.unvaluedOne : format(t.unvalued, { count: String(n.unvalued.length) })}</p>
            <ul>
              {n.unvalued.map((a) => (
                <li key={a.id}>
                  <Link href="/bienes">{a.description}</Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      </>
    ),
    protection: (
      <>
        {p.inForce.length === 0 ? (
          <p>{t.noneInForce}</p>
        ) : (
          <ul className="entries">
            {p.inForce.map((x) => (
              <li key={x.id} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{format(t.policyLine, { kind: m.insurance.kinds[x.kind], insured: x.insured })}</span>
                  <span className="hint-text">{x.endsOn ? format(t.policyUntil, { insurer: x.insurer, date: day(x.endsOn) }) : x.insurer}</span>
                  {x.renewingSoon && <span className="hint-text budget-over">{t.renewingSoon}</span>}
                </span>
                <span className="num entry-amount">{x.sumInsuredMinor ? money(x.sumInsuredMinor, x.currency) : t.noSum}</span>
              </li>
            ))}
          </ul>
        )}
        {p.lapsed.length > 0 && (
          <div className="notice notice-error">
            <p>{t.lapsedTitle}</p>
            <ul>
              {p.lapsed.map((x) => (
                <li key={x.id}>{format(x.endedTermOn ? t.lapsedLine : t.lapsedLineNoDate, { kind: m.insurance.kinds[x.kind], insured: x.insured, insurer: x.insurer, date: x.endedTermOn ? day(x.endedTermOn) : '' })}</li>
              ))}
            </ul>
          </div>
        )}
      </>
    ),
    resilience: (
      <>
        <p className="net-worth-figure num">{r.months ? format(t.months, { months: months(r.months) }) : '—'}</p>
        {/* FR-305: the computation, in full. */}
        <p>{format(t.computation, { reserves: money(r.reservesMinor), monthly: money(r.monthlyCommittedMinor), months: r.months ? months(r.months) : '—' })}</p>
        <p className="hint-text">
          {r.then.months
            ? format(t.resilienceThen, { date: day(r.then.asOf), months: months(r.then.months), reserves: money(r.then.reservesMinor), monthly: money(r.then.monthlyCommittedMinor) })
            : format(t.resilienceThenNone, { date: day(r.then.asOf) })}
        </p>
        <h3>{t.commitmentsTitle}</h3>
        <ul className="entries">
          {r.commitments.map((c) => (
            <li key={c.obligationId} className="entry-row">
              <span className="entry-main">
                <span className="person-name">{c.payee}</span>
                {c.cadence !== 'monthly' && <span className="hint-text">{format(t.perMonthOf, { amount: money(c.amountMinor), cadence: t.cadence[c.cadence as keyof typeof t.cadence] ?? c.cadence })}</span>}
              </span>
              <span className="num entry-amount">{money(c.monthlyMinor)}</span>
            </li>
          ))}
        </ul>
        {r.emergencyFund && (
          <p className="hint-text">
            {format(r.emergencyFund.savedMinor === null ? t.fundNoAccount : t.fund, {
              name: r.emergencyFund.name,
              months: String(r.emergencyFund.monthsAimed),
              target: money(r.emergencyFund.targetMinor),
              saved: money(r.emergencyFund.savedMinor ?? '0'),
            })}
          </p>
        )}
      </>
    ),
    longTerm: (
      <>
        <h3>{t.retirementTitle}</h3>
        {!lt.retirementKeptHere ? (
          <p className="hint-text">{t.retirementElsewhere}</p>
        ) : lt.retirement.length === 0 ? (
          <p className="hint-text">{t.retirementNone}</p>
        ) : (
          <ul className="entries">
            {lt.retirement.map((f) => (
              <li key={f.fund} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{f.fund}</span>
                  <span className="hint-text">{format(t.retirementAsOf, { date: day(f.asOf) })}</span>
                </span>
                <span className="num entry-amount">{money(f.balanceMinor, f.currency)}</span>
              </li>
            ))}
          </ul>
        )}
        <h3>{t.goalsTitle}</h3>
        {lt.goals.length === 0 ? (
          <p className="hint-text">{t.goalsNone}</p>
        ) : (
          <ul className="entries">
            {lt.goals.map((g) => (
              <li key={g.id} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{g.name}</span>
                  <span className="hint-text">{format(t.goalBy, { date: day(g.targetDate), target: money(g.targetMinor) })}</span>
                </span>
                <span className="num entry-amount">{g.savedMinor === null ? '—' : money(g.savedMinor)}</span>
              </li>
            ))}
          </ul>
        )}
      </>
    ),
  };

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <section className="card wide-card" aria-labelledby="when-title">
        <h2 id="when-title">{format(t.asOf, { date: day(v.asOf), since: day(v.since) })}</h2>
        {sinceRefused && <p className="notice notice-error">{t.sinceRefused}</p>}
        <form method="get" className="payoff-budget">
          <div className="field">
            <label htmlFor="desde">{t.compareWith}</label>
            <div className="input-row">
              <input id="desde" name="desde" type="date" max={dayBefore(v.asOf)} defaultValue={v.since} />
            </div>
          </div>
          <button type="submit" className="btn btn-ghost">
            {t.show}
          </button>
        </form>
      </section>
      {POSITION_SECTIONS.map((key) => section(key, bodies[key]))}
    </div>
  );
}
