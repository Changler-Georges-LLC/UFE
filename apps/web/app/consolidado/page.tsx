import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CreateConsolidation, EliminationForm, MemberRate } from '@/components/ConsolidationForms';
import type { ConsolidationReport, GroupView, Total } from '@/lib/consolidation';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount, TYPE_ORDER } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, getSpaces } from '@/lib/session.server';

/**
 * E28 / US-124 / FR-288–FR-290, AC-28.4, AC-28.5: the person's businesses seen together — worked out now
 * from each business's own books, every figure opening into each business and the eliminations, which are
 * report adjustments and never posted.
 */
export default async function ConsolidatedPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.consolidation;
  const q = await searchParams;
  const businesses = (await getSpaces()).filter((s) => s.kind === 'business');
  const listRes = await apiGet<{ consolidations: GroupView[] }>('/v1/me/consolidations');
  const groups = listRes.ok ? listRes.data.consolidations : [];
  const asked = typeof q.g === 'string' ? q.g : undefined;
  const group = groups.find((g) => g.id === asked) ?? groups[0];
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santo_Domingo' }).format(new Date());
  const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const from = isDay(q.desde) ? q.desde : `${today.slice(0, 7)}-01`;
  const to = isDay(q.hasta) ? q.hasta : today;
  const reportRes = group ? await apiGet<ConsolidationReport>(`/v1/me/consolidations/${group.id}/report?from=${from}&to=${to}`) : null;
  const report = reportRes?.ok ? reportRes.data : null;
  const reportError = reportRes && !reportRes.ok ? t.errors.entity_not_permitted : null;
  const accounts: Record<string, { id: string; label: string }[]> = {};
  if (group) {
    for (const mem of group.members) {
      const res = await apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${mem.spaceId}/accounts`);
      accounts[mem.spaceId] = res.ok
        ? res.data.accounts.filter((a) => !a.isGroup && !a.archived && (a.type === 'income' || a.type === 'expense' || a.moneyKind || a.templateKey === 'receivables' || a.templateKey === 'payables' || a.templateKey === 'loans')).map((a) => ({ id: a.id, label: accountName(a, m.accountNames) }))
        : [];
    }
  }
  const currency = group?.presentationCurrency ?? 'DOP';
  const money = (minor: string, cur = currency) => formatMinor(minor, cur, locale);
  const nameOf = (spaceId: string) => group?.members.find((x) => x.spaceId === spaceId)?.name ?? '—';
  const memberOf = (spaceId: string) => group?.members.find((x) => x.spaceId === spaceId);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const rowLabel = (r: ConsolidationReport['rows'][0]) => (r.templateKey ? (m.accountNames[r.templateKey as keyof typeof m.accountNames] ?? r.templateKey) : (r.name ?? r.key));
  const breakdown = (byEntity: { entityId: string; amountMinor: string; localMinor?: string }[], eliminations: string, consolidated: string) => (
    <details>
      <summary className="hint-text">{t.breakdown}</summary>
      <ul className="draft-lines">
        {byEntity.map((b) => {
          const mem = memberOf(b.entityId);
          return (
            <li key={b.entityId} className="hint-text">
              {b.localMinor !== undefined && mem && mem.rate !== '1'
                ? format(t.entityLocal, { entity: nameOf(b.entityId), local: money(b.localMinor, mem.functionalCurrency), rate: mem.rate, amount: money(b.amountMinor) })
                : format(t.entityPart, { entity: nameOf(b.entityId), amount: money(b.amountMinor) })}
            </li>
          );
        })}
        <li className="hint-text">{format(t.eliminationsPart, { amount: money(eliminations) })}</li>
        <li className="hint-text">{format(t.consolidatedPart, { amount: money(consolidated) })}</li>
      </ul>
    </details>
  );
  const totalRow = (label: string, total: Total) => (
    <li className="entry-row">
      <span className="entry-main">
        <span className="person-name">{label}</span>
        {breakdown(total.byEntity, total.eliminationsMinor, total.consolidatedMinor)}
      </span>
      <span className="num entry-amount">{money(total.consolidatedMinor)}</span>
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
        {groups.length > 1 && (
          <p className="confirm-actions">
            {groups.map((g) => (
              <Link key={g.id} href={`/consolidado?g=${g.id}`} className={`btn btn-small ${g.id === group?.id ? 'btn-primary' : 'btn-ghost'}`}>
                {g.name}
              </Link>
            ))}
          </p>
        )}
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          {!group && <p className="card wide-card hint-text">{businesses.length < 2 ? t.needTwo : t.none}</p>}
          {group && (
            <section className="card wide-card" aria-labelledby="members-title">
              <h2 id="members-title">
                {group.name} · {t.members}
              </h2>
              <ul className="entries">
                {group.members.map((mem) => (
                  <li key={mem.spaceId} className="entry-row">
                    <span className="entry-main">
                      <span className="hint-text">{format(t.memberRow, { name: mem.name ?? '—', currency: mem.functionalCurrency, rate: mem.rate, source: mem.rateSource })}</span>
                      <MemberRate groupId={group.id} member={mem} m={t} />
                    </span>
                  </li>
                ))}
              </ul>
              <form className="confirm-actions date-range" action="/consolidado">
                <input type="hidden" name="g" value={group.id} />
                <label className="hint-text">
                  {t.from} <input type="date" name="desde" defaultValue={from} />
                </label>
                <label className="hint-text">
                  {t.to} <input type="date" name="hasta" defaultValue={to} />
                </label>
                <button type="submit" className="btn btn-ghost btn-small">
                  {t.show}
                </button>
              </form>
            </section>
          )}
          {reportError && <p className="notice notice-error">{reportError}</p>}
          {/* AC-28.4: every line and total opens into each business and the eliminations. */}
          {report && (
            <section className="card wide-card" aria-labelledby="report-title">
              <h2 id="report-title">{format(t.statementTitle, { from: day(report.from), to: day(report.to) })}</h2>
              <p className="hint-text">{format(t.positionNote, { to: day(report.to) })}</p>
              {TYPE_ORDER.map((type) => (
                <div key={type}>
                  <h3>{t.types[type]}</h3>
                  <ul className="entries">
                    {report.rows
                      .filter((r) => r.type === type)
                      .map((r) => (
                        <li key={r.key} className="entry-row">
                          <span className="entry-main">
                            <span>{rowLabel(r)}</span>
                            {breakdown(r.byEntity, r.eliminationsMinor, r.consolidatedMinor)}
                          </span>
                          <span className="num entry-amount">{money(r.consolidatedMinor)}</span>
                        </li>
                      ))}
                    {totalRow(format(t.totalOf, { type: t.types[type].toLowerCase() }), report.totals[type])}
                  </ul>
                </div>
              ))}
              <ul className="entries">{totalRow(t.types.result, report.totals.result)}</ul>
            </section>
          )}
          {group && (
            <section className="card wide-card" aria-labelledby="elim-title">
              <h2 id="elim-title">{t.eliminationsTitle}</h2>
              {group.eliminations.length === 0 ? (
                <p className="hint-text">{t.noEliminations}</p>
              ) : (
                <ul className="entries">
                  {group.eliminations.map((e) => (
                    <li key={e.id} className="entry-row">
                      <span className="entry-main">
                        <span className="person-name">{format(t.eliminationRow, { description: e.description, date: day(e.effectiveOn) })}</span>
                        {e.lines.map((l) => (
                          <span key={l.lineNo} className="hint-text">
                            {format(t.eliminationLine, {
                              entity: nameOf(l.entityId),
                              account: accounts[l.entityId]?.find((a) => a.id === l.accountId)?.label ?? '—',
                              direction: t.directions[l.direction],
                              amount: money(l.amountMinor),
                            })}
                          </span>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
        <div className="stack-lg">
          {group && <EliminationForm group={group} accountsOf={accounts} currency={currency} locale={locale} today={today} m={t} />}
          {businesses.length >= 2 && <CreateConsolidation businesses={businesses.map((b) => ({ id: b.id, name: b.name ?? '—', currency: b.functionalCurrency }))} m={t} />}
        </div>
      </div>
    </div>
  );
}
