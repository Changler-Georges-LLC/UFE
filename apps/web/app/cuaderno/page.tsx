import Link from 'next/link';
import { redirect } from 'next/navigation';
import { NotebookEditor } from '@/components/NotebookEditor';
import { format, MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import type { BatchView } from '@/lib/notebook';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/** Never the other side of a notebook line: moved only by invoices, bills and stock, or posted by the product. */
const NOT_A_CATEGORY = new Set(['receivables', 'payables', 'inventory', 'cash_over_short', 'cost_of_sales', 'sales_discounts', 'bad_debts', 'inventory_shrinkage']);

/** US-060 / FR-121: a guided path for a paper notebook, one page at a time. */
export default async function NotebookPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.notebook;
  const detail = await apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  const [accountsRes, batchesRes] = await Promise.all([
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ batches: BatchView[] }>(`/v1/spaces/${spaceId}/imports`),
  ]);
  if (!accountsRes.ok) redirect('/inicio');
  const accounts = accountsRes.data.accounts.filter((a) => !a.isGroup && !a.archived && !NOT_A_CATEGORY.has(a.templateKey ?? ''));
  const money = accounts.filter((a) => a.moneyKind);
  const categories = { in: accounts.filter((a) => a.type === 'income'), out: accounts.filter((a) => a.type === 'expense') };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: space.timezone }).format(new Date(iso));
  const batches = batchesRes.ok ? batchesRes.data.batches : [];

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
          <NotebookEditor spaceId={spaceId} money={money} categories={categories} today={today} currency={space.functionalCurrency} locale={locale} m={t} names={m.accountNames} />
        </div>
        <div className="stack-lg side-stack">
          {/* FR-123: every page brought in stays on record. */}
          <section className="card" aria-labelledby="pages-title">
            <h2 id="pages-title">{t.historyTitle}</h2>
            {batches.length === 0 ? (
              <p className="hint-text">{t.historyEmpty}</p>
            ) : (
              <ul className="entries">
                {batches.map((b) => (
                  <li key={b.id} className="entry-row">
                    <span className="hint-text">{format(t.historyRow, { date: day(b.createdAt), written: String(b.writtenCount), already: String(b.alreadyRecordedCount) })}</span>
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
