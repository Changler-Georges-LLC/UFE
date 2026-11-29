import { formatTaxId } from '@ufe/shared';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { PrepareDraft } from '@/components/PrepareDraft';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { percent } from '@/lib/rules';
import { apiGet, getCurrentSession } from '@/lib/session.server';
import type { ItbisEstimate } from '@/lib/tax-profile';

/**
 * E17 / US-089 / FR-182: a month's IT-1 estimate, in six parts the taxpayer can take apart — base, rate,
 * result, confidence, next action and basis. It is labelled an estimate throughout and never shown as an
 * amount to pay, an invoice or a filed return (FR-186, AC-17.4); incomplete records are said, not hidden.
 */
export default async function ItbisEstimatePage({ params }: { params: Promise<{ period: string }> }) {
  const { period } = await params;
  if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(period)) notFound();
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const all = MESSAGES[locale];
  const t = all.taxEstimate;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const monthName = new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${period}-01T00:00:00Z`));
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const money = (minor: string) => formatMinor(minor, 'DOP', locale);
  const shortDay = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const signed = (minor: string) => (minor.startsWith('-') ? money(minor) : `+${money(minor)}`);
  const monthOf = (p: string) => new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${p}-01T00:00:00Z`));
  const head = (
    <div className="page-head">
      <Link href={`/calendario-fiscal?year=${period.slice(0, 4)}`} className="back-link">
        {t.back}
      </Link>
      <h1>
        {format(t.title, { period: monthName })} <span className="tag tag-orange">{t.tag}</span>
      </h1>
      <p className="hint-text">{t.lead}</p>
    </div>
  );
  const res = await apiGet<{ estimate: ItbisEstimate }>(`/v1/spaces/${spaceId}/tax-estimates/it1?period=${period}`);
  if (!res.ok) {
    if (res.status === 401) redirect('/entrar');
    const code = res.error?.code ?? 'generic';
    const details = (res.error?.details ?? {}) as { title?: string; version?: number };
    const text = format((t.errors as Record<string, string>)[code] ?? t.errors.generic, { title: details.title ?? '', version: String(details.version ?? '') });
    return (
      <div className="dash">
        {head}
        <p className="notice notice-error" role="alert">
          {text}
        </p>
        {code.startsWith('tax_') && (
          <p>
            <Link href="/perfil-fiscal">{t.basis.profileLink}</Link>
          </p>
        )}
      </div>
    );
  }
  const e = res.data.estimate;
  const names = all.accountNames;
  const rateName = (rate: 'general' | 'reduced', bp: number) => format(rate === 'general' ? t.rate.general : t.rate.reduced, { rate: percent(bp, locale) });
  const lines = (list: ItbisEstimate['base']['charged']) =>
    list.length === 0 ? (
      <p className="hint-text">{t.base.none}</p>
    ) : (
      <ul className="entries">
        {list.map((l) => (
          <li key={`${l.rate}-${l.rateBp}`} className="stack">
            <span className="hint-text">{format(t.base.line, { rate: rateName(l.rate, l.rateBp), net: money(l.netMinor), tax: money(l.itbisMinor), n: String(l.documents) })}</span>
            {/* US-090 / FR-183: every document behind the line, each linked to its entry. */}
            <details>
              <summary>{format(t.base.items, { n: String(l.items.length) })}</summary>
              <ul className="entries">
                {l.items.map((i) => (
                  <li key={`${i.kind}-${i.id}`} className="entry-row">
                    <span className="entry-main">
                      <span>{format(i.kind === 'sale' ? t.base.itemSale : t.base.itemBill, { reference: i.reference ?? t.base.itemNoRef, date: shortDay(i.date) })}</span>
                      <span className="hint-text">
                        {format(t.base.itemLine, { net: money(i.netMinor), tax: money(i.itbisMinor) })} · <Link href={`/libro/asientos/${i.entryId}`}>{t.base.openEntry}</Link>
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    );
  const unsigned = !e.basis.itbis.signed || (e.basis.deadlines && !e.basis.deadlines.signed);
  const nextLink = e.nextAction.code === 'reconcile' ? ['/conciliacion', t.next.reconcileLink] : e.nextAction.code === 'attach_documents' ? ['/compras', t.next.purchasesLink] : e.nextAction.code === 'review_imports' ? ['/libro', t.next.ledgerLink] : null;

  return (
    <div className="dash">
      {head}
      {unsigned && (
        <p className="notice notice-error" role="note">
          {t.unsigned}
        </p>
      )}
      <div className="stack-lg">
        <section className="card wide-card stack" aria-labelledby="est-base">
          <h2 id="est-base">{t.base.title}</h2>
          <p className="hint-text">{t.base.lead}</p>
          <h3 className="subhead">{t.base.charged}</h3>
          {lines(e.base.charged)}
          <h3 className="subhead">{t.base.paid}</h3>
          {lines(e.base.paid)}
          <p className="hint-text">{format(t.base.counts, { sales: String(e.base.sales), bills: String(e.base.bills) })}</p>
        </section>

        <section className="card wide-card stack" aria-labelledby="est-rate">
          <h2 id="est-rate">{t.rate.title}</h2>
          <p>
            {rateName('general', e.rate.generalBp)} · {rateName('reduced', e.rate.reducedBp)}
          </p>
          <p className="hint-text">
            {format(t.rate.rule, { title: e.rate.ruleSet.title, version: String(e.rate.ruleSet.version) })} <Link href={`/reglas/${e.rate.ruleSet.id}`}>{all.rules.open}</Link>
          </p>
        </section>

        <section className="card wide-card stack" aria-labelledby="est-result">
          <h2 id="est-result">{t.result.title}</h2>
          <dl className="payslip-sum">
            <div>
              <dt>{t.result.charged}</dt>
              <dd className="num">{money(e.result.chargedMinor)}</dd>
            </div>
            <div>
              <dt>{t.result.paid}</dt>
              <dd className="num">{money(e.result.paidMinor)}</dd>
            </div>
            <div>
              <dt>{t.result.difference}</dt>
              <dd className="num">{money(e.result.differenceMinor)}</dd>
            </div>
          </dl>
          <p>{t.result[e.result.direction]}</p>
          {!e.result.complete && (
            <p className="notice notice-error" role="note">
              {t.result.incomplete}
            </p>
          )}
        </section>

        <section className="card wide-card stack" aria-labelledby="est-confidence">
          <h2 id="est-confidence">
            {t.confidence.title} <span className={`tag ${e.confidence.level === 'high' ? 'tag-green' : 'tag-orange'}`}>{t.confidence.levels[e.confidence.level]}</span>
          </h2>
          {e.confidence.reasons.length === 0 ? (
            <p className="hint-text">{t.confidence.high}</p>
          ) : (
            <ul className="stack">
              {e.confidence.reasons.map((r) => (
                <li key={r.code}>
                  {r.code === 'unreconciled'
                    ? format(t.confidence.unreconciled, { accounts: r.accounts.map((a) => accountName({ ...a, code: '' }, names)).join(', ') })
                    : format(t.confidence[r.code], { n: String(r.count) })}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card wide-card stack" aria-labelledby="est-next">
          <h2 id="est-next">{t.next.title}</h2>
          <p>{e.nextAction.code === 'file' ? format(t.next.file, { date: e.nextAction.dueOn ? day(e.nextAction.dueOn) : '—' }) : t.next[e.nextAction.code]}</p>
          {nextLink && (
            <p>
              <Link href={nextLink[0]!}>{nextLink[1]}</Link>
            </p>
          )}
          {e.nextAction.code !== 'file' && e.nextAction.dueOn && <p className="hint-text">{format(t.next.due, { date: day(e.nextAction.dueOn) })}</p>}
          {/* E18 / US-091: a draft with its evidence — never a filing. */}
          <PrepareDraft spaceId={spaceId} period={period} m={all.declarationDraft} />
        </section>

        {/* FR-187: what moved since last month, in the same components, and why. */}
        <section className="card wide-card stack" aria-labelledby="est-change">
          <h2 id="est-change">{e.change ? format(t.change.title, { period: monthOf(e.change.previousPeriod) }) : format(t.change.title, { period: '—' })}</h2>
          {e.change ? (
            <>
              <p className="hint-text">{format(t.change.charged, { delta: signed(e.change.base.chargedNetDeltaMinor) })}</p>
              <p className="hint-text">{format(t.change.paid, { delta: signed(e.change.base.paidNetDeltaMinor) })}</p>
              <p className="hint-text">
                {e.change.rate.changed
                  ? format(t.change.rateChanged, { version: String(e.change.rate.previous.version), general: percent(e.change.rate.previous.generalBp, locale), reduced: percent(e.change.rate.previous.reducedBp, locale) })
                  : format(t.change.rateSame, { version: String(e.change.rate.previous.version) })}
              </p>
              <p className="hint-text">{format(t.change.result, { previous: money(e.change.result.previousDifferenceMinor), delta: signed(e.change.result.deltaMinor) })}</p>
              <p>{t.change.cause[e.change.cause]}</p>
            </>
          ) : (
            <p className="hint-text">{t.change.none}</p>
          )}
        </section>

        <section className="card wide-card stack" aria-labelledby="est-basis">
          <h2 id="est-basis">{t.basis.title}</h2>
          <p className="hint-text">
            {format(t.basis.profile, { category: all.taxProfile.categories[e.basis.profile.category], taxId: formatTaxId(e.basis.profile.taxId), date: day(e.basis.profile.effectiveFrom) })}{' '}
            <Link href="/perfil-fiscal">{t.basis.profileLink}</Link>
          </p>
          <p className="hint-text">{format(t.basis.itbis, { title: e.basis.itbis.title, version: String(e.basis.itbis.version) })}</p>
          {e.basis.deadlines && <p className="hint-text">{format(t.basis.deadlines, { title: e.basis.deadlines.title, version: String(e.basis.deadlines.version) })}</p>}
        </section>
      </div>
    </div>
  );
}
