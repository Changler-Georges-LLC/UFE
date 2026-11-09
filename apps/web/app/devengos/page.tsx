import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ExplainDifference, NewAccrualForm, ReceiptForm, ReleaseAccruals } from '@/components/AccrualForms';
import { type AccrualView, SYSTEM_CATEGORY_KEYS } from '@/lib/accruals';
import { lastEndedMonth, monthLabel } from '@/lib/fixed-assets';
import { format, MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * E27 / US-119 / FR-275, FR-276, AC-27.6: accruals, prepayments and deferred income, each with a schedule
 * that sums exactly; an accrual's bill reverses it, linked, and any difference stays in view until explained.
 */
export default async function AccrualsPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.accruals;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [itemsRes, accountsRes] = await Promise.all([
    apiGet<{ items: AccrualView[]; unexplained: number }>(`/v1/spaces/${spaceId}/accruals`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  if (!itemsRes.ok || !accountsRes.ok) redirect('/inicio');
  const { items, unexplained } = itemsRes.data;
  const all = accountsRes.data.accounts.filter((a) => !a.isGroup && !a.archived);
  const expenses = all.filter((a) => a.type === 'expense' && !SYSTEM_CATEGORY_KEYS.has(a.templateKey ?? ''));
  const incomes = all.filter((a) => a.type === 'income' && !SYSTEM_CATEGORY_KEYS.has(a.templateKey ?? ''));
  const money = all.filter((a) => a.moneyKind);
  const amount = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const signed = (minor: string) => (minor.startsWith('-') ? amount(minor) : `+${amount(minor)}`);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  // Kept on screen once there are items, so its result stays readable after the page refreshes.
  const pending = items.length > 0;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      {/* AC-27.6: differences are surfaced at the top, not left in the detail. */}
      {unexplained > 0 && (
        <div className="notice notice-info" role="status">
          {unexplained === 1 ? t.unexplainedOne : format(t.unexplained, { count: String(unexplained) })}
        </div>
      )}
      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="items-title">
            <h2 id="items-title">{t.listTitle}</h2>
            {items.length === 0 ? (
              <p className="hint-text">{t.empty}</p>
            ) : (
              <ul className="entries">
                {items.map((i) => (
                  <li key={i.id} className="entry-row">
                    <span className="entry-main stack">
                      <span className="person-name">
                        {i.description} <span className="tag">{t.kinds[i.kind]}</span> <span className="tag">{t.states[i.state]}</span>
                      </span>
                      <span className="hint-text">{format(t.line, { amount: amount(i.amountMinor), months: String(i.months), month: monthLabel(i.firstMonth, locale) })}</span>
                      <span className="hint-text">{format(t.released, { amount: amount(i.releasedMinor), total: amount(i.amountMinor) })}</span>
                      <details>
                        <summary className="hint-text">{t.schedule}</summary>
                        <ul className="draft-lines">
                          {i.schedule.map((r) => (
                            <li key={r.period} className="hint-text">
                              {format(t.row, { month: monthLabel(r.period, locale), amount: amount(r.amountMinor) })} <span className="tag">{t[r.status]}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                      {i.settlement && (
                        <span className="hint-text">
                          {BigInt(i.settlement.reversedMinor) > 0n
                            ? format(t.reversal, { amount: amount(i.settlement.reversedMinor), date: day(i.settlement.settledOn) })
                            : i.settlement.actualMinor === '0'
                              ? t.noBill
                              : null}
                        </span>
                      )}
                      {/* FR-276, AC-27.6: estimate against actual, and the difference — never folded away. */}
                      {i.settlement && i.difference && (
                        <span className={i.difference.note ? 'hint-text' : 'person-name budget-over'}>
                          {format(t.difference, { estimate: amount(i.amountMinor), actual: amount(i.settlement.actualMinor), difference: signed(i.difference.minor) })}
                        </span>
                      )}
                      {i.difference?.note && <span className="hint-text">{format(t.differenceNote, { note: i.difference.note })}</span>}
                      {permissions.canPost && i.difference && !i.difference.note && <ExplainDifference spaceId={spaceId} item={i} m={t} />}
                      {permissions.canPost && i.kind === 'accrual' && !i.settlement && (
                        <ReceiptForm spaceId={spaceId} item={i} money={money} currency={space.functionalCurrency} locale={locale} today={today} m={t} names={m.accountNames} />
                      )}
                    </span>
                    <span className="num entry-amount">{amount(i.amountMinor)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        {permissions.canPost && (
          <div className="stack-lg">
            {pending && <ReleaseAccruals spaceId={spaceId} latest={lastEndedMonth(today)} currency={space.functionalCurrency} locale={locale} m={t} />}
            <NewAccrualForm spaceId={spaceId} expenses={expenses} incomes={incomes} money={money} currency={space.functionalCurrency} locale={locale} today={today} m={t} names={m.accountNames} />
          </div>
        )}
      </div>
    </div>
  );
}
