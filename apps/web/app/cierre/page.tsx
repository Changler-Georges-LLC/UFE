import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CloseMonthButton } from '@/components/CloseMonthButton';
import { ReopenMonthForm } from '@/components/ReopenMonthForm';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { type Blocker, type ChangeView, type CloseChecklist, type CloseView, previousMonth, type StatementLine, type StatementsView } from '@/lib/periods';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
}

const nextOf = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/** US-054 / FR-108, FR-109, AC-10.2, AC-10.9: close a business month, every blocker named with where to fix it. */
export default async function ClosePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.periodClose;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space } = detail.data;
  const asked = (await searchParams).mes;
  const wanted = typeof asked === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : undefined;
  const listRes = await apiGet<{ checklist: CloseChecklist }>(`/v1/spaces/${spaceId}/periods/close${wanted ? `?month=${wanted}` : ''}`);
  if (!listRes.ok) redirect('/cierre');
  const list = listRes.data.checklist;
  const [statementsRes, closesRes] = await Promise.all([
    apiGet<StatementsView>(`/v1/spaces/${spaceId}/periods/statements?month=${list.month}`),
    apiGet<{ closes: CloseView[] }>(`/v1/spaces/${spaceId}/periods/closes`),
  ]);
  if (!statementsRes.ok || !closesRes.ok) redirect('/inicio');
  // US-056: what changed after each earlier close of the month, listed under it.
  const reopenedChanges = await Promise.all(
    list.reopened.map(async (c) => {
      const res = await apiGet<{ changes: ChangeView[] }>(`/v1/spaces/${spaceId}/periods/closes/${c.id}/changes`);
      return [c.id, res.ok ? res.data.changes : []] as const;
    }),
  );
  const changesOf = new Map(reopenedChanges);
  const view = statementsRes.data;
  const st = view.statements;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const tag = locale === 'es' ? 'es-DO' : locale;
  const monthName = (ym: string) => new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-01T00:00:00Z`));
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
  const name = (l: { name?: string | null; templateKey?: string | null; code?: string }) => accountName({ name: l.name ?? null, templateKey: l.templateKey ?? null, code: l.code ?? '' }, m.accountNames);

  const describe = (b: Blocker): string => {
    const text = t.blockers[b.kind];
    switch (b.kind) {
      case 'month_not_ended':
      case 'previous_month_open':
      case 'month_already_closed':
        return format(text, { month: monthName(b.month!) });
      case 'account_not_reconciled':
      case 'cash_not_counted':
        return format(text, { account: name({ name: b.accountName, templateKey: b.templateKey }) });
      case 'variance_unresolved':
        return format(text, { date: day(b.periodEnd!), amount: money(b.varianceMinor!) });
      case 'ecf_unreconciled':
        return format(text, { encf: b.encf!, amount: money(b.varianceMinor!) });
      default:
        return format(text, { control: t.controlNames[b.control as keyof typeof t.controlNames] ?? b.control ?? '' });
    }
  };
  // Where each blocker is resolved: a resolution path, not only a refusal (AC-09.5).
  const fixHref = (b: Blocker): string | null => {
    switch (b.kind) {
      case 'account_not_reconciled':
      case 'variance_unresolved':
        return `/conciliacion?cuenta=${b.accountId}`;
      case 'cash_not_counted':
        return b.templateKey === 'cash_register' ? '/cuadre' : `/libro/cuentas/${b.accountId}`;
      case 'control_mismatch':
      case 'control_incident':
        return '/ventas';
      case 'ecf_unreconciled':
        return `/ventas/e-cf/${b.documentId}`;
      default:
        return null;
    }
  };
  const changeList = (changes: ChangeView[]) => (
    <ul className="entries">
      {changes.map((c) => (
        <li key={c.entryId} className="entry-row">
          <span className="entry-main">
            <span className="person-name">{c.description}</span>
            <span className="hint-text">
              {day(c.entryDate)} · {t.changeKinds[c.kind]}
              {c.reversalReason && ` · ${t.reversalReasons[c.reversalReason as keyof typeof t.reversalReasons] ?? c.reversalReason}`}
              {c.reversalNote && ` · ${c.reversalNote}`}
            </span>
            {c.original && <span className="hint-text block">{format(t.corrects, { description: c.original.description, date: day(c.original.entryDate) })}</span>}
          </span>
          <span className="num entry-amount">{money(c.amountMinor)}</span>
        </li>
      ))}
    </ul>
  );
  const lines = (items: StatementLine[]) =>
    items.map((l) => (
      <li key={l.code} className="entry-row">
        <span className="entry-main">
          <span className="person-name">{name(l)}</span>
          <span className="hint-text">{l.code}</span>
        </span>
        <span className="num entry-amount">{money(l.amountMinor)}</span>
      </li>
    ));
  const total = (label: string, amount: string) => (
    <li className="entry-row">
      <span className="entry-main">
        <span className="person-name">{label}</span>
      </span>
      <span className="num entry-amount">
        <strong>{money(amount)}</strong>
      </span>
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
      <nav className="expected-actions" aria-label={t.title}>
        <Link href={`/cierre?mes=${previousMonth(list.month)}`} className="btn btn-ghost btn-small">
          {format(t.previous, { month: monthName(previousMonth(list.month)) })}
        </Link>
        <Link href={`/cierre?mes=${nextOf(list.month)}`} className="btn btn-ghost btn-small">
          {format(t.next, { month: monthName(nextOf(list.month)) })}
        </Link>
      </nav>
      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="checks-title">
            <div className="card-head">
              <h2 id="checks-title">{monthName(list.month)}</h2>
              {list.close && <span className="tag tag-blue">{t.closedTag}</span>}
            </div>
            {list.close ? (
              <>
                <p className="hint-text">{format(t.closedOn, { date: day(list.close.closedAt) })}</p>
                <p className="hint-text">
                  {t.fingerprint}
                  <code className="statement-raw">{list.close.statementsHash}</code>
                </p>
                {/* FR-112: the close record as a file of its own, readable without UFE. */}
                <a href={`/cierre/exportar/${list.close.id}`} className="btn btn-ghost btn-small" download>
                  {t.export.link}
                </a>
                {list.permissions.reopen ? (
                  <ReopenMonthForm spaceId={spaceId} closeId={list.close.id} lead={format(t.reopen.lead, { month: monthName(list.month) })} m={t.reopen} />
                ) : (
                  <p className="hint-text">{t.ownerOnly}</p>
                )}
              </>
            ) : (
              <>
                <h3>{t.checksTitle}</h3>
                {list.sequence.length > 0 && (
                  <ul className="entries">
                    {list.sequence.map((b) => (
                      <li key={b.kind} className="entry-row">
                        <span className="person-name budget-over">{describe(b)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <ul className="entries">
                  {list.checks.map((c) => (
                    <li key={c.key} className="entry-row sale-row">
                      <span className="entry-main">
                        <span className="person-name">
                          {t.checks[c.key]}
                          <span className={`tag ${c.ok ? 'tag-blue' : 'tag-orange'}`}>{c.ok ? t.ok : String(c.blockers.length)}</span>
                        </span>
                        {c.key in t.checkHelp && <span className="hint-text">{t.checkHelp[c.key as keyof typeof t.checkHelp]}</span>}
                        {/* AC-10.2: each blocker named, with the way to resolve it. */}
                        {c.blockers.map((b, i) => {
                          const href = fixHref(b);
                          return (
                            <span key={i} className="hint-text block budget-over">
                              {describe(b)}{' '}
                              {href && (
                                <Link href={href}>
                                  {t.fix[b.kind as keyof typeof t.fix]}
                                </Link>
                              )}
                            </span>
                          );
                        })}
                      </span>
                    </li>
                  ))}
                </ul>
                {/* FR-206: sales with an e-NCF and no accepted e-CF, named without stopping the close. */}
                {list.notices.length > 0 && (
                  <div className="stack">
                    <h3 className="subhead">{t.noticesTitle}</h3>
                    <ul className="entries">
                      {list.notices.map((n) => (
                        <li key={n.saleId} className="entry-row">
                          <span className="entry-main">
                            <Link href="/ventas/e-cf">{format(t.notices[n.kind], { reference: n.reference, date: day(n.soldOn), amount: money(n.totalMinor) })}</Link>
                            {n.ecfState && <span className="hint-text block">{format(t.noticeState, { state: m.ecf.states[n.ecfState as keyof typeof m.ecf.states] ?? n.ecfState })}</span>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {list.permissions.close && list.canClose && (
                  <CloseMonthButton spaceId={spaceId} month={list.month} label={format(t.close, { month: monthName(list.month) })} confirm={format(t.confirm, { month: monthName(list.month) })} m={t} />
                )}
              </>
            )}
            {/* US-055 / AC-10.4: a reopened close stays in the history, with its reason and its fingerprint. */}
            {list.reopened.length > 0 && (
              <>
                <h3>{t.reopenedTitle}</h3>
                <ul className="entries">
                  {list.reopened.map((c) => (
                    <li key={c.id} className="entry-row">
                      <span className="entry-main">
                        <span className="person-name">{format(t.reopenedRow, { closed: day(c.closedAt), reopened: day(c.reopenedAt!) })}</span>
                        <span className="hint-text">{c.reopenReason}</span>
                        <code className="statement-raw">{c.statementsHash}</code>
                        {(changesOf.get(c.id) ?? []).length > 0 && changeList(changesOf.get(c.id)!)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
          {/* US-056 / AC-10.5: corrections sit beside the locked statements, never inside them. */}
          {view.label === 'closed' && (
            <section className="card wide-card" aria-labelledby="changes-title">
              <h2 id="changes-title">{t.changesTitle}</h2>
              <p className="hint-text">{t.changesHelp}</p>
              {view.changedSinceClose.length === 0 ? <p className="hint-text">{t.changesNone}</p> : changeList(view.changedSinceClose)}
            </section>
          )}
          {/* AC-10.9: statements for any month — kept at the close, or labelled as not closed. */}
          <section className="card wide-card" aria-labelledby="bs-title">
            <h2 id="bs-title">{format(t.balanceSheet, { date: day(st.periodEnd) })}</h2>
            <p className={`hint-text ${view.label === 'unclosed' ? 'budget-over' : ''}`}>{view.label === 'closed' ? t.closedLabel : t.unclosed}</p>
            <h3>{t.assets}</h3>
            <ul className="entries">
              {lines(st.balanceSheet.assets)}
              {total(t.total, st.balanceSheet.totals.assetsMinor)}
            </ul>
            <h3>{t.liabilities}</h3>
            <ul className="entries">
              {lines(st.balanceSheet.liabilities)}
              {total(t.total, st.balanceSheet.totals.liabilitiesMinor)}
            </ul>
            <h3>{t.equity}</h3>
            <ul className="entries">
              {lines(st.balanceSheet.equity)}
              {total(t.retained, st.balanceSheet.totals.retainedMinor)}
            </ul>
          </section>
          <section className="card wide-card" aria-labelledby="pl-title">
            <h2 id="pl-title">{format(t.incomeStatement, { month: monthName(st.month) })}</h2>
            <h3>{t.income}</h3>
            <ul className="entries">
              {lines(st.incomeStatement.income)}
              {total(t.total, st.incomeStatement.incomeMinor)}
            </ul>
            <h3>{t.expenses}</h3>
            <ul className="entries">
              {lines(st.incomeStatement.expenses)}
              {total(t.total, st.incomeStatement.expensesMinor)}
            </ul>
            <ul className="entries">{total(t.result, st.incomeStatement.resultMinor)}</ul>
          </section>
        </div>
        <div className="stack-lg side-stack">
          <section className="card" aria-labelledby="history-title">
            <h2 id="history-title">{t.historyTitle}</h2>
            {closesRes.data.closes.length === 0 ? (
              <p className="hint-text">{t.historyEmpty}</p>
            ) : (
              <ul className="entries">
                {closesRes.data.closes.map((c) => (
                  <li key={c.id} className="entry-row">
                    <span className="entry-main">
                      <Link href={`/cierre?mes=${c.month}`} className="person-name">
                        {monthName(c.month)}
                      </Link>
                      <span className="hint-text">{format(t.closedOn, { date: day(c.closedAt) })}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
