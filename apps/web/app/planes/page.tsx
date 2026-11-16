import { CADENCES, methodsFor, NEVER_GATED, type Plan } from '@ufe/shared';
import Link from 'next/link';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { Catalogue } from '@/lib/pricing';
import { apiGetPublic, apiPost, getCurrentSession, getSpaces } from '@/lib/session.server';

/**
 * US-075 / FR-149, FR-150, FR-152: the price page — every plan, what it adds and what it never takes
 * away, every cadence's price, how it renews and how to cancel — for anyone, signed in or not.
 */
export default async function PricePage() {
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.pricing;
  const res = await apiGetPublic<{ catalogue: Catalogue }>('/v1/plans?market=DO');
  const session = await getCurrentSession();
  const active = session ? (await getSpaces()).find((s) => s.isActive) : undefined;
  // US-080 / FR-159: that a signed-in person saw the prices, for the cohort report. Never blocks the page.
  if (session) void apiPost('/v1/commercial/events', { kind: 'price_page_view' });
  if (!res.ok) return <p className="notice notice-error">{t.unavailable}</p>;
  const c = res.data.catalogue;
  const money = (minor: string) => formatMinor(minor, c.currency, locale);
  const names = m.plans.names as Record<Plan, string>;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href={session ? '/inicio' : '/'} className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
        {c.placeholder && <p className="notice notice-info">{t.placeholder}</p>}
      </div>
      <div className="plan-grid">
        {c.plans.map((p) => (
          <section key={p.plan} className="card plan-card" aria-labelledby={`plan-${p.plan}`}>
            <h2 id={`plan-${p.plan}`}>{names[p.plan]}</h2>
            <p className="hint-text">{t.who[p.plan]}</p>
            {p.prices.length === 0 ? (
              <p className="plan-price">{t.free}</p>
            ) : (
              <table className="price-table">
                <caption className="visually-hidden">{format(t.pricesOf, { plan: names[p.plan] })}</caption>
                <tbody>
                  {CADENCES.map((cad) => {
                    const price = p.prices.find((x) => x.cadence === cad);
                    return price ? (
                      <tr key={cad}>
                        <th scope="row">{t.cadences[cad]}</th>
                        <td className="num">{money(price.amountMinor)}</td>
                        <td className="hint-text">{methodsFor(cad).length === 1 ? t.cardOnly : t.cardOrTransfer}</td>
                      </tr>
                    ) : null;
                  })}
                </tbody>
              </table>
            )}
            <h3>{p.plan === 'gratis' ? t.includes : t.adds}</h3>
            <ul className="stack">
              {(p.plan === 'gratis' ? t.gratisIncludes : p.unlocks.map((u) => m.plans.capabilities[u])).map((line) => (
                <li key={line} className="hint-text">
                  {line}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <section className="card wide-card" aria-labelledby="terms-title">
        <h2 id="terms-title">{t.termsTitle}</h2>
        <p>
          <strong>{t.renewalTitle}</strong> {t.renewal}
        </p>
        <p>
          <strong>{t.cancelTitle}</strong> {t.cancel}
        </p>
        <p>
          <strong>{t.trialTitle}</strong> {t.trial}
        </p>
        <p>
          <strong>{m.plans.neverTitle}:</strong> {NEVER_GATED.map((k) => m.plans.never[k]).join(' · ')}
        </p>
        {active?.role === 'owner' ? (
          <Link href="/planes/pagar" className="btn btn-primary btn-block">
            {format(t.choose, { plan: names[active.kind === 'personal' ? 'personal' : active.kind === 'household' ? 'hogar' : 'negocio'] })}
          </Link>
        ) : !session ? (
          <Link href="/registro" className="btn btn-primary btn-block">
            {t.start}
          </Link>
        ) : null}
      </section>
    </div>
  );
}
