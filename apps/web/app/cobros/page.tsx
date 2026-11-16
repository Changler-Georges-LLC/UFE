import Link from 'next/link';
import { redirect } from 'next/navigation';
import { PromiseControl } from '@/components/PromiseControl';
import { WriteOffControl } from '@/components/WriteOffControl';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { AGEING_BUCKETS, type Ageing, ageingDate } from '@/lib/sales';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * US-043 / FR-088: who is late, by how much — buckets from the due date, with any promise date shown
 * beside it, never instead of it. The date comes through `?fecha=`, so it works without script.
 */
export default async function AgeingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.ageing;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const asOf = ageingDate((await searchParams).fecha, today);
  const res = await apiGet<Ageing>(`/v1/spaces/${spaceId}/receivables/ageing?asOf=${asOf}`);
  if (!res.ok) redirect('/inicio');
  const a = res.data;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/ventas" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>

      <section className="card wide-card" aria-labelledby="ageing-totals">
        <div className="card-head">
          <h2 id="ageing-totals">{format(t.asOf, { date: day(a.asOf) })}</h2>
          <span className="num">{money(a.totals.all)}</span>
        </div>
        <dl className="ageing-buckets">
          {AGEING_BUCKETS.map((b) => (
            <div key={b} className={`is-${b}`}>
              <dt>{t.buckets[b]}</dt>
              <dd className="num">{money(a.totals[b])}</dd>
            </div>
          ))}
        </dl>
        <form method="get" className="payoff-budget">
          <div className="field">
            <label htmlFor="fecha">{t.date}</label>
            <div className="input-row">
              <input id="fecha" name="fecha" type="date" max={today} defaultValue={a.asOf} />
            </div>
          </div>
          <button type="submit" className="btn btn-ghost">
            {t.show}
          </button>
        </form>
      </section>

      <div className="dash-grid">
        <section className="card wide-card" aria-labelledby="ageing-invoices">
          <h2 id="ageing-invoices">{t.invoicesTitle}</h2>
          {a.invoices.length === 0 ? (
            <p className="hint-text">{t.empty}</p>
          ) : (
            AGEING_BUCKETS.filter((b) => a.invoices.some((i) => i.bucket === b)).map((b) => (
              <div key={b}>
                <h3 className="subhead">{t.buckets[b]}</h3>
                <ul className="entries">
                  {a.invoices
                    .filter((i) => i.bucket === b)
                    .map((i) => (
                      <li key={i.saleId} className="entry-row sale-row">
                        <span className="entry-main">
                          <span className="person-name">
                            {i.reference} · {i.customerName}
                          </span>
                          <span className="hint-text">
                            {format(t.due, { date: day(i.dueOn) })}
                            {i.daysPastDue > 0 && ` · ${format(t.late, { days: String(i.daysPastDue) })}`}
                          </span>
                          {/* AC-08.3: the promise, separately — it does not move the invoice. */}
                          {i.promisedOn && (
                            <span className={`hint-text block ${i.promiseBroken ? 'budget-over' : ''}`}>
                              {format(i.promiseBroken ? t.promiseBroken : t.promised, { date: day(i.promisedOn) })}
                              {i.promiseChanges > 1 && ` · ${format(t.moved, { count: String(i.promiseChanges - 1) })}`}
                            </span>
                          )}
                        </span>
                        <span className="num entry-amount">{money(i.outstandingMinor)}</span>
                        {permissions.canPost && a.asOf === today && (
                          <span className="expected-actions sale-pay">
                            <PromiseControl spaceId={spaceId} saleId={i.saleId} promisedOn={i.promisedOn} minDate={i.soldOn} m={t.promise} />
                            <WriteOffControl spaceId={spaceId} saleId={i.saleId} reference={i.reference} owed={money(i.outstandingMinor)} m={m.writeOff} />
                          </span>
                        )}
                      </li>
                    ))}
                </ul>
              </div>
            ))
          )}
        </section>
        {a.customers.length > 0 && (
          <div className="stack-lg side-stack">
          <section className="card" aria-labelledby="ageing-customers">
            <h2 id="ageing-customers">{t.customersTitle}</h2>
            <ul className="entries">
              {a.customers.map((c) => {
                const late = BigInt(c.totals.all) - BigInt(c.totals.current);
                return (
                  <li key={c.customerId} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">{c.customerName}</span>
                      {late > 0n && <span className="hint-text budget-over">{format(t.lateAmount, { amount: money(late.toString()) })}</span>}
                    </span>
                    <span className="num entry-amount">{money(c.totals.all)}</span>
                  </li>
                );
              })}
            </ul>
          </section>
          </div>
        )}
      </div>
    </div>
  );
}
