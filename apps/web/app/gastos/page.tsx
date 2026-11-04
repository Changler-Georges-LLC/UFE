import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AttachReceipt } from '@/components/AttachReceipt';
import { RefundButton } from '@/components/RefundButton';
import { SpendForm } from '@/components/SpendForm';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import type { CategoryMonth, SpendView } from '@/lib/spending';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-020: record a purchase with what it was for, see recent ones with their receipts, and where the month went. */
export default async function SpendingPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.spending;

  const [detail, accountsRes, recentRes, monthRes] = await Promise.all([
    apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ spending: SpendView[] }>(`/v1/spaces/${spaceId}/spending?limit=20`),
    apiGet<CategoryMonth>(`/v1/spaces/${spaceId}/spending/by-category`),
  ]);
  if (!detail.ok || !accountsRes.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const accounts = accountsRes.data.accounts;
  const recent = recentRes.ok ? recentRes.data.spending : [];
  const month = monthRes.ok ? monthRes.data : null;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const nameOf = (id: string) => {
    const a = byId.get(id);
    return a ? accountName(a, m.accountNames) : '—';
  };
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const dateFmt = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const monthName = month
    ? new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { month: 'long', timeZone: 'UTC' }).format(new Date(`${month.month}-01T00:00:00Z`))
    : '';
  const biggest = month?.categories[0] ? BigInt(month.categories[0].amountMinor) : 0n;
  // A category can be net negative in a month when a refund came back for an earlier purchase.
  const share = (minor: string) => (biggest <= 0n || BigInt(minor) <= 0n ? 0 : Number((BigInt(minor) * 1000n) / biggest) / 10);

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
          {permissions.canPost && (
            <SpendForm
              spaceId={spaceId}
              currency={space.functionalCurrency}
              accounts={accounts}
              today={today}
              locale={locale}
              m={t.form}
              names={m.accountNames}
            />
          )}

          <section className="card wide-card" aria-labelledby="recent-spend-title">
            <h2 id="recent-spend-title">{t.recent.title}</h2>
            {recent.length === 0 ? (
              <p className="hint-text">{t.recent.empty}</p>
            ) : (
              <ul className="entries">
                {recent.map((s) => {
                  const label = s.payee ?? nameOf(s.lines[0]!.categoryAccountId);
                  return (
                    <li key={s.id} className={`entry-row spend-row ${s.reversalEntryId ? 'is-reversed' : ''}`}>
                      <span className="entry-main">
                        <span className="person-name">
                          {label}
                          {s.lines.length > 1 && <span className="tag tag-blue">{t.recent.split}</span>}
                          {s.reversalEntryId && <span className="tag">{t.recent.reversed}</span>}
                          {s.refundedMinor !== '0' && (
                            <span className="tag tag-orange">
                              {s.refundedMinor === s.totalMinor ? t.recent.fullyRefunded : format(t.recent.refunded, { amount: money(s.refundedMinor) })}
                            </span>
                          )}
                        </span>
                        <span className="hint-text">
                          {dateFmt.format(new Date(`${s.spentOn}T00:00:00Z`))} · {format(t.recent.paidWith, { account: nameOf(s.paymentAccountId) })}
                          {s.note && ` · ${s.note}`}
                        </span>
                        <span className="spend-lines">
                          {s.lines.map((l) => (
                            <span key={l.lineNo} className="chip">
                              {nameOf(l.categoryAccountId)}
                              {s.lines.length > 1 && <span className="num"> {money(l.amountMinor)}</span>}
                            </span>
                          ))}
                        </span>
                        {(s.receipts.length > 0 || permissions.canPost) && (
                          <span className="spend-receipts">
                            {s.receipts.map((r, i) => (
                              <a
                                key={r.id}
                                href={`/v1/spaces/${spaceId}/documents/${r.id}`}
                                target="_blank"
                                rel="noopener"
                                className="receipt-link"
                                title={r.filename}
                              >
                                {s.receipts.length > 1 ? `${t.recent.receipt} ${i + 1}` : t.recent.receipt}
                              </a>
                            ))}
                            {permissions.canPost && !s.reversalEntryId && (
                              <AttachReceipt spaceId={spaceId} spendId={s.id} label={label} m={t.recent} />
                            )}
                            {permissions.canPost && !s.reversalEntryId && (
                              <RefundButton
                                spaceId={spaceId}
                                spend={s}
                                label={label}
                                accounts={accounts}
                                currency={space.functionalCurrency}
                                today={today}
                                locale={locale}
                                m={t.refund}
                                names={m.accountNames}
                              />
                            )}
                          </span>
                        )}
                      </span>
                      <span className="num entry-amount">{money(s.totalMinor)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <section className="card" aria-labelledby="month-spend-title">
          <h2 id="month-spend-title">{format(t.month.title, { month: monthName })}</h2>
          {!month || month.categories.length === 0 ? (
            <p className="hint-text">{t.month.empty}</p>
          ) : (
            <>
              <dl className="payslip-sum">
                <div className="payslip-net">
                  <dt>{t.month.total}</dt>
                  <dd className="num">{money(month.totalMinor)}</dd>
                </div>
              </dl>
              <ul className="category-bars">
                {month.categories.map((c) => (
                  <li key={c.categoryAccountId}>
                    <span className="category-bar-head">
                      <span>
                        {nameOf(c.categoryAccountId)}
                        <span className="hint-text">
                          {c.count > 0 && ` · ${c.count === 1 ? t.month.countOne : format(t.month.count, { count: String(c.count) })}`}
                          {c.refundedMinor !== '0' && ` · ${format(t.month.refunded, { amount: money(c.refundedMinor) })}`}
                        </span>
                      </span>
                      <span className="num">{money(c.amountMinor)}</span>
                    </span>
                    <span className="category-bar" aria-hidden="true">
                      <span style={{ width: `${share(c.amountMinor)}%` }} />
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
