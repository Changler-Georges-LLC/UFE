import Link from 'next/link';
import { Estimate } from '@/components/Treatment';
import { redirect } from 'next/navigation';
import { asOfFromParam, type NetWorthAccount, type NetWorthView } from '@/lib/assets';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
}

/**
 * US-032 / FR-066–FR-068: what is owned less what is owed, at a stated date, and how complete that
 * figure is. Unvalued assets are named, never summed as zero. The date comes back through the URL,
 * so it works without any script.
 */
export default async function NetWorthPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.netWorth;

  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const asOf = asOfFromParam((await searchParams).fecha, today);
  const res = await apiGet<NetWorthView>(`/v1/spaces/${spaceId}/net-worth?asOf=${asOf}`);
  if (!res.ok) redirect('/inicio');
  const nw = res.data;

  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const c = nw.coverage;
  const accountRow = (a: NetWorthAccount) => (
    <li key={a.id} className="entry-row">
      <span className="entry-main">
        <span className="person-name">{accountName(a, m.accountNames)}</span>
      </span>
      <span className="num entry-amount">{money(a.balanceMinor)}</span>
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

      <section className="card wide-card net-worth-head" aria-labelledby="net-worth-figure">
        <div className="card-head">
          <h2 id="net-worth-figure">{format(t.asOf, { date: day(nw.asOf) })}</h2>
          <span className={`tag ${c.level === 'partial' ? 'tag-orange' : 'tag-blue'}`}>{t.level[c.level]}</span>
        </div>
        {c.estimated > 0 ? (
          // US-082 / AC-15.3: resting on estimates, the figure is an estimate — with its basis, never as a fact.
          <Estimate label={m.treatments.estimate} basis={format(m.treatments.netWorthBasis, { count: String(c.estimated) })}>
            <span className="num">{money(nw.netWorthMinor)}</span>
          </Estimate>
        ) : (
          <p className="net-worth-figure num">{money(nw.netWorthMinor)}</p>
        )}
        {/* FR-066 / AC-06.3: the figure always says how much of it rests on a value. */}
        {c.total > 0 ? (
          <p className="net-worth-coverage">
            <strong>{format(c.total === 1 ? t.coverageOne : t.coverage, { withValue: String(c.withValue), total: String(c.total) })}</strong>
            <span className="hint-text"> · {format(t.coverageDetail, { valued: String(c.valued), estimated: String(c.estimated) })}</span>
          </p>
        ) : (
          <p className="hint-text">{t.noAssets}</p>
        )}
        {c.reasons.length > 0 && (
          <ul className="net-worth-reasons">
            {c.reasons.map((r) => (
              <li key={r}>
                {c.unvalued === 1 ? t.reasons.unvalued_one : format(t.reasons.unvalued_assets, { count: String(c.unvalued) })}
              </li>
            ))}
          </ul>
        )}
        <form method="get" className="payoff-budget">
          <div className="field">
            <label htmlFor="fecha">{t.date}</label>
            <div className="input-row">
              <input id="fecha" name="fecha" type="date" max={today} defaultValue={nw.asOf} />
            </div>
          </div>
          <button type="submit" className="btn btn-ghost">
            {t.show}
          </button>
        </form>
        <Link href="/asistente?cifra=net_worth" className="btn btn-ghost btn-small">
          {m.assistant.explainLink}
        </Link>
      </section>

      <div className="dash-grid">
        <section className="card wide-card" aria-labelledby="have-title">
          <div className="card-head">
            <h2 id="have-title">{t.have}</h2>
            <span className="num">{money(nw.assetsMinor)}</span>
          </div>
          {nw.accounts.assets.length > 0 && (
            <>
              <h3 className="subhead">{t.accountsTitle}</h3>
              <ul className="entries">{nw.accounts.assets.map(accountRow)}</ul>
            </>
          )}
          {nw.register.assets.length > 0 && (
            <>
              <h3 className="subhead">{t.registerTitle}</h3>
              <ul className="entries">
                {nw.register.assets.map((a) => (
                  <li key={a.id} className={`entry-row ${a.amountMinor === null ? 'is-unvalued' : ''}`}>
                    <span className="entry-main">
                      <span className="person-name">{a.description}</span>
                      <span className="hint-text">
                        {a.amountMinor === null ? m.assets.categories[a.category] : format(t.valuedOn, { basis: m.assets.bases[a.basis!], date: day(a.valuedOn!) })}
                      </span>
                    </span>
                    {/* FR-067: an unvalued asset shows words, never a zero. */}
                    {a.amountMinor === null ? <span className="tag tag-orange">{t.unvalued}</span> : <span className="num entry-amount">{money(a.amountMinor)}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p>
            <Link href="/bienes">{t.toRegister}</Link>
          </p>
        </section>

        <section className="card wide-card" aria-labelledby="owe-title">
          <div className="card-head">
            <h2 id="owe-title">{t.owe}</h2>
            <span className="num">{money(nw.liabilitiesMinor)}</span>
          </div>
          {nw.accounts.liabilities.length > 0 ? <ul className="entries">{nw.accounts.liabilities.map(accountRow)}</ul> : <p className="hint-text">{t.noLiabilities}</p>}
        </section>
      </div>
    </div>
  );
}
