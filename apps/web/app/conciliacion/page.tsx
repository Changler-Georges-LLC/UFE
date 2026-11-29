import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ManualLineForm, ReconcileForm, ReconciliationActions, StatementImportForm, StatementLineActions } from '@/components/Reconciliation';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { ImportView, ReconciliationView, StatementLineView } from '@/lib/reconciliation';
import type { Provider } from '@/lib/connections';
import type { BankFeedView } from '@/lib/reconciliation';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** Posted by the product on its own, or moved only by invoices, bills and stock: never the other side of a bank line. */
const NOT_A_COUNTERPART = new Set(['receivables', 'payables', 'inventory', 'cash_over_short', 'cost_of_sales', 'sales_discounts', 'bad_debts', 'inventory_shrinkage']);

/** US-050 / FR-100–FR-102, FR-104: import a bank statement, confirm its movements, reconcile the account. */
export default async function ReconciliationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.reconciliation;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [accountsRes, providersRes] = await Promise.all([apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`), apiGet<{ providers: Provider[] }>('/v1/connections/providers')]);
  // E24: lines a bank connection brought are named by the provider's name.
  const providerName = (key: string) => (providersRes.ok ? providersRes.data.providers.find((p) => p.key === key)?.name : undefined) ?? key;
  if (!accountsRes.ok) redirect('/inicio');
  const accounts = accountsRes.data.accounts;
  const statementAccounts = accounts.filter((a) => (a.moneyKind === 'bank' || a.moneyKind === 'cash') && !a.isGroup && !a.archived);
  const wanted = (await searchParams).cuenta;
  const account =
    statementAccounts.find((a) => a.id === wanted) ?? statementAccounts.find((a) => a.moneyKind === 'bank') ?? statementAccounts[0];
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());

  const head = (
    <div className="page-head">
      <Link href="/inicio" className="back-link">
        {t.back}
      </Link>
      <h1>{t.title}</h1>
      <p className="hint-text">{t.lead}</p>
    </div>
  );
  if (!account) {
    return (
      <div className="dash">
        {head}
        <p className="notice notice-error">{t.noAccounts}</p>
      </div>
    );
  }

  const q = `accountId=${account.id}`;
  const [importsRes, linesRes, recsRes] = await Promise.all([
    apiGet<{ imports: ImportView[] }>(`/v1/spaces/${spaceId}/statement-imports?${q}`),
    apiGet<{ lines: StatementLineView[]; feed: BankFeedView }>(`/v1/spaces/${spaceId}/statement-lines?${q}`),
    apiGet<{ reconciliations: ReconciliationView[] }>(`/v1/spaces/${spaceId}/reconciliations?${q}`),
  ]);
  if (!importsRes.ok || !linesRes.ok || !recsRes.ok) redirect('/inicio');
  const last = importsRes.data.imports[0];
  const lines = linesRes.data.lines;
  const feed = linesRes.data.feed;
  const when = (iso: string) => new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: space.timezone }).format(new Date(iso));
  const waiting = lines.filter((l) => l.state === 'unmatched');
  const done = lines.filter((l) => l.state !== 'unmatched').slice(-10).reverse();
  const recs = recsRes.data.reconciliations;
  const usable = accounts.filter((a) => !a.isGroup && !a.archived && a.id !== account.id && !NOT_A_COUNTERPART.has(a.templateKey ?? ''));
  const counterparts = {
    in: usable.filter((a) => a.type === 'income' || a.type === 'equity' || a.type === 'liability' || a.moneyKind),
    out: usable.filter((a) => a.type === 'expense' || a.type === 'equity' || a.type === 'liability' || a.moneyKind),
  };
  const monthStart = `${today.slice(0, 8)}01`;

  return (
    <div className="dash">
      {head}
      {statementAccounts.length > 1 && (
        <nav className="expected-actions" aria-label={t.account}>
          {statementAccounts.map((a) => (
            <Link key={a.id} href={`/conciliacion?cuenta=${a.id}`} className={`btn btn-small ${a.id === account.id ? 'btn-primary' : 'btn-ghost'}`} aria-current={a.id === account.id ? 'page' : undefined}>
              {accountName(a, m.accountNames)}
            </Link>
          ))}
        </nav>
      )}
      <div className="dash-grid">
        <div className="stack-lg">
          {last && (
            <section className="card wide-card" aria-labelledby="last-import-title">
              <h2 id="last-import-title">{last.fileName ? format(t.last, { name: last.fileName, date: day(last.createdAt.slice(0, 10)) }) : format(t.lastPasted, { date: day(last.createdAt.slice(0, 10)) })}</h2>
              <p className="hint-text">
                {format(t.import.result, { fresh: String(last.newCount), already: String(last.alreadyRecordedCount), unreadable: String(last.unreadable.length) })}
              </p>
              {/* FR-104 / AC-09.6: every unreadable row by its line, with a way to enter it by hand. */}
              {last.unreadable.length > 0 && (
                <>
                  <h3>{t.unreadableTitle}</h3>
                  <ul className="entries">
                    {last.unreadable.map((u) => (
                      <li key={u.line} className="entry-row sale-row">
                        <span className="entry-main">
                          <span className="person-name budget-over">{format(t.unreadableLine, { line: String(u.line), reason: t.reasons[u.reason] })}</span>
                          <code className="statement-raw">{u.raw}</code>
                        </span>
                        {permissions.canPost && (
                          <span className="expected-actions sale-pay">
                            <ManualLineForm spaceId={spaceId} accountId={account.id} today={today} currency={space.functionalCurrency} locale={locale} m={t.manual} />
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}
          {/* E24 / FR-252: each linked bank account's last read — or since when the bank could not read it. */}
          {feed.sources.map((src) => (
            <p key={`${src.connectionId}:${src.accountRef}`} className={`notice ${src.unavailable ? 'notice-error' : 'notice-info'}`} role={src.unavailable ? 'alert' : 'note'}>
              {src.unavailable
                ? format(t.feed.unavailable, { provider: providerName(src.provider), since: when(src.unavailable.since) })
                : src.lastReadAt
                  ? format(t.feed.lastRead, { provider: providerName(src.provider), when: when(src.lastReadAt) })
                  : format(t.feed.notRead, { provider: providerName(src.provider) })}
            </p>
          ))}
          {/* FR-246: pending authorisations — holds, never movements to confirm. */}
          {feed.holds.length > 0 && (
            <section className="card wide-card" aria-labelledby="holds-title">
              <h2 id="holds-title">{t.feed.holdsTitle}</h2>
              <p className="hint-text">{t.feed.holdsLead}</p>
              <ul className="entries">
                {feed.holds.map((h) => (
                  <li key={h.factId} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">{h.description}</span>
                      <span className="hint-text">
                        {day(h.date)} · {providerName(h.provider)}
                      </span>
                    </span>
                    <span className="num entry-amount">{money(h.amountMinor)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="card wide-card" aria-labelledby="waiting-title">
            <h2 id="waiting-title">{t.lines.title}</h2>
            {feed.queue.count > 0 && feed.queue.oldestDays !== null && (
              <p className="hint-text">{format(t.feed.queue, { count: String(feed.queue.count), days: String(feed.queue.oldestDays) })}</p>
            )}
            {waiting.some((l) => l.provider) && <p className="hint-text">{t.lines.fedNote}</p>}
            {waiting.some((l) => l.proposal) && <p className="hint-text">{t.lines.rejectNote}</p>}
            {waiting.length === 0 ? (
              <p className="hint-text">{t.lines.empty}</p>
            ) : (
              <ul className="entries">
                {waiting.map((l) => (
                  <li key={l.id} className="entry-row sale-row">
                    <span className="entry-main">
                      <span className="person-name">{l.description}</span>
                      <span className="hint-text">
                        {day(l.postedOn)}
                        {l.reference && ` · ${l.reference}`}
                        {l.ageDays !== null && ` · ${l.ageDays === 0 ? t.lines.ageToday : format(t.lines.age, { days: String(l.ageDays) })}`}
                      </span>
                      {l.proposal && <span className="hint-text block">{format(t.lines.proposal, { description: l.proposal.description, date: day(l.proposal.entryDate) })}</span>}
                      {l.provider && <span className="hint-text block">{format(t.lines.fromBank, { provider: providerName(l.provider.provider) })}</span>}
                      {l.provider?.part === 'fee' && <span className="hint-text block">{t.lines.feeLine}</span>}
                    </span>
                    <span className="num entry-amount">{money(l.amountMinor)}</span>
                    {permissions.canPost && (
                      <span className="expected-actions sale-pay">
                        <StatementLineActions spaceId={spaceId} line={l} counterparts={counterparts} m={t.lines} names={m.accountNames} />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {done.length > 0 && (
            <section className="card wide-card" aria-labelledby="done-title">
              <h2 id="done-title">{t.lines.doneTitle}</h2>
              <p className="hint-text">{t.lines.unmatchNote}</p>
              <ul className="entries">
                {done.map((l) => (
                  <li key={l.id} className="entry-row sale-row">
                    <span className="entry-main">
                      <span className="person-name">{l.description}</span>
                      <span className="hint-text">
                        {day(l.postedOn)} · {l.state === 'matched' ? t.lines.matched : t.lines.recorded}
                      </span>
                    </span>
                    <span className="num entry-amount">{money(l.amountMinor)}</span>
                    {permissions.canPost && l.state === 'matched' && (
                      <span className="expected-actions">
                        <StatementLineActions spaceId={spaceId} line={l} counterparts={counterparts} m={t.lines} names={m.accountNames} />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {/* FR-102: a variance is surfaced, never smoothed; unresolved, it will block the close (FR-103). */}
          <section className="card wide-card" aria-labelledby="recs-title">
            <h2 id="recs-title">{t.rec.title}</h2>
            {recs.length === 0 ? (
              <p className="hint-text">{t.rec.empty}</p>
            ) : (
              <ul className="entries">
                {recs.map((r) => (
                  <li key={r.id} className="entry-row sale-row">
                    <span className="entry-main">
                      <span className="person-name">
                        {format(t.rec.row, { start: day(r.periodStart), end: day(r.periodEnd) })}
                        <span className={`tag ${r.state === 'balanced' ? 'tag-blue' : 'tag-orange'}`}>{t.rec.states[r.state]}</span>
                      </span>
                      <span className="hint-text">
                        {t.rec.statement} {money(r.statementClosingMinor)} · {t.rec.computed} {money(r.computedMinor)}
                      </span>
                      {r.varianceReason && (
                        <span className="hint-text block">
                          {t.rec.varianceReasons[r.varianceReason]}
                          {r.note && ` · ${r.note}`}
                        </span>
                      )}
                      {r.unmatchedInPeriod > 0 && <span className="hint-text block">{format(t.rec.unmatched, { count: String(r.unmatchedInPeriod) })}</span>}
                      {r.state === 'unresolved' && <span className="hint-text block budget-over">{t.rec.blocksClose}</span>}
                    </span>
                    <span className={`num entry-amount ${r.varianceMinor === '0' ? '' : 'budget-over'}`}>
                      <span className="hint-text block">{t.rec.variance}</span>
                      {money(r.varianceMinor)}
                    </span>
                    {permissions.canPost && r.state !== 'balanced' && (
                      <span className="expected-actions sale-pay">
                        <ReconciliationActions spaceId={spaceId} rec={r} m={t.rec} />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <StatementImportForm spaceId={spaceId} accountId={account.id} m={t.import} />
            <ReconcileForm
              key={last?.id ?? 'none'}
              spaceId={spaceId}
              accountId={account.id}
              defaults={{ start: last?.periodStart ?? monthStart, end: last?.periodEnd ?? today, closingMinor: last?.closingBalanceMinor ?? null }}
              today={today}
              currency={space.functionalCurrency}
              locale={locale}
              m={t.rec}
            />
          </div>
        )}
      </div>
    </div>
  );
}
