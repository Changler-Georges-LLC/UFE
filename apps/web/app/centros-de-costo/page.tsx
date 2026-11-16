import { DIMENSION_KINDS } from '@ufe/shared';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArchiveValue, CloseCommitment, CommitmentForm, NewValueForm, ValueBudgetForm } from '@/components/DimensionForms';
import type { DimensionsView } from '@/lib/dimensions';
import { monthLabel } from '@/lib/fixed-assets';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * E27 / US-121 / FR-279, FR-280: which part of the business earns — each cost centre and project with
 * what it earned and spent, its own budget, and what is committed against it, never counted as owed.
 */
export default async function CostCentresPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.dimensions;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const asked = (await searchParams).mes;
  const month = typeof asked === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : today.slice(0, 7);
  const [viewRes, suppliersRes, billsRes] = await Promise.all([
    apiGet<DimensionsView>(`/v1/spaces/${spaceId}/dimensions?month=${month}`),
    apiGet<{ suppliers: { id: string; name: string; archived?: boolean }[] }>(`/v1/spaces/${spaceId}/suppliers`),
    apiGet<{ bills: { id: string; supplierName: string; reference: string | null; totalMinor: string; billedOn: string }[] }>(`/v1/spaces/${spaceId}/bills?month=${month}`),
  ]);
  if (!viewRes.ok) redirect('/inicio');
  const view = viewRes.data;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const nameOf = new Map(view.values.map((v) => [v.id, v.name]));
  const suppliers = suppliersRes.ok ? suppliersRes.data.suppliers.filter((s) => !s.archived) : [];
  const bills = (billsRes.ok ? billsRes.data.bills : []).map((b) => ({ id: b.id, label: `${b.supplierName}${b.reference ? ` · ${b.reference}` : ''} · ${money(b.totalMinor)}` }));
  const [y, mo] = month.split('-').map(Number) as [number, number];
  const shift = (n: number) => {
    const total = y * 12 + (mo - 1) + n;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
  };

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
        <p className="confirm-actions">
          <Link href={`/centros-de-costo?mes=${shift(-1)}`} className="btn btn-ghost btn-small">
            ← {monthLabel(shift(-1), locale)}
          </Link>
          <strong>{monthLabel(month, locale)}</strong>
          <Link href={`/centros-de-costo?mes=${shift(1)}`} className="btn btn-ghost btn-small">
            {monthLabel(shift(1), locale)} →
          </Link>
        </p>
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          {DIMENSION_KINDS.map((kind) => {
            const r = view.report[kind];
            return (
              <section key={kind} className="card wide-card" aria-labelledby={`${kind}-title`}>
                <h2 id={`${kind}-title`}>{t.kinds[kind]}</h2>
                {r.rows.length === 0 ? (
                  <p className="hint-text">{t.noValues}</p>
                ) : (
                  <ul className="entries">
                    {r.rows.map((row) => {
                      const value = row.valueId ? view.values.find((v) => v.id === row.valueId) : null;
                      const over = row.remainingMinor !== null && row.remainingMinor.startsWith('-');
                      return (
                        <li key={row.valueId ?? 'none'} className="entry-row">
                          <span className="entry-main">
                            <span className="person-name">
                              {value ? value.name : t.none}
                              {value?.archived && <span className="tag">{t.archived}</span>}
                            </span>
                            <span className="hint-text">{format(t.row, { income: money(row.incomeMinor), expense: money(row.expenseMinor) })}</span>
                            {row.valueId === null && <span className="hint-text">{t.untaggedHelp}</span>}
                            {row.budget && (
                              <>
                                <span className={over ? 'hint-text budget-over' : 'hint-text'}>
                                  {format(t.budgetLine, { budget: money(row.budget.expenseMinor), committed: money(row.committedMinor), remaining: money(row.remainingMinor!) })}
                                </span>
                                {row.budget.incomeMinor !== '0' && <span className="hint-text">{format(t.incomeTarget, { target: money(row.budget.incomeMinor) })}</span>}
                              </>
                            )}
                            {!row.budget && row.valueId && (
                              <span className="hint-text">{row.committedMinor !== '0' ? format(t.committedOnly, { committed: money(row.committedMinor) }) : t.noBudget}</span>
                            )}
                            {permissions.canPost && value && (
                              <span className="confirm-actions">
                                {!value.archived && <ValueBudgetForm spaceId={spaceId} valueId={value.id} month={month} current={row.budget} currency={space.functionalCurrency} locale={locale} m={t} />}
                                <ArchiveValue spaceId={spaceId} value={value} m={t} />
                              </span>
                            )}
                          </span>
                          <span className={`num entry-amount ${row.resultMinor.startsWith('-') ? 'negative' : ''}`}>{money(row.resultMinor)}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <p className="hint-text">{format(t.totals, { income: money(r.totals.incomeMinor), expense: money(r.totals.expenseMinor), result: money(r.totals.resultMinor) })}</p>
              </section>
            );
          })}
          {/* FR-280: committed, shown against the budget — never in payables, never in the ledger. */}
          <section className="card wide-card" aria-labelledby="commitments-title">
            <h2 id="commitments-title">{t.commitments.title}</h2>
            <p className="hint-text">{t.commitments.lead}</p>
            {view.commitments.length === 0 ? (
              <p className="hint-text">{t.commitments.empty}</p>
            ) : (
              <ul className="entries">
                {view.commitments.map((c) => (
                  <li key={c.id} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">
                        {c.description} <span className="tag">{t.commitments.states[c.state]}</span>
                      </span>
                      <span className="hint-text">
                        {[c.costCentreId && nameOf.get(c.costCentreId), c.projectId && nameOf.get(c.projectId)].filter(Boolean).join(' · ')} · {c.expectedOn}
                      </span>
                      {c.supplierName && <span className="hint-text">{format(t.commitments.supplier, { name: c.supplierName })}</span>}
                      {c.closedNote && <span className="hint-text">{c.closedNote}</span>}
                      {permissions.canPost && c.state === 'open' && <CloseCommitment spaceId={spaceId} commitment={c} bills={bills} m={t} />}
                    </span>
                    <span className="num entry-amount">{money(c.amountMinor)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        {permissions.canPost && (
          <div className="stack-lg">
            <NewValueForm spaceId={spaceId} m={t} />
            {view.values.some((v) => !v.archived) && (
              <CommitmentForm spaceId={spaceId} values={view.values} suppliers={suppliers} currency={space.functionalCurrency} locale={locale} today={today} m={t} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
