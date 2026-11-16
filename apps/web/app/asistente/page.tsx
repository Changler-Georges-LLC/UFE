import { EXPLAINABLE_FIGURES, type ExplainableFigure } from '@ufe/shared';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AssistantDrafts } from '@/components/AssistantDrafts';
import { ExplainFigure } from '@/components/ExplainFigure';
import { RuleQuestion } from '@/components/RuleQuestion';
import type { AssistantDraft, Disclosure } from '@/lib/assistant';
import { MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/**
 * E32 / US-132 / FR-316: the assistant, introduced as one before anything else — what it sees, what it
 * cannot do — then a figure explained from the records behind it.
 */
export default async function AssistantPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.assistant;
  const [about, accounts, detail, drafts] = await Promise.all([
    apiGet<{ disclosure: Disclosure }>('/v1/assistant'),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ space: Omit<SpaceSummary, 'isActive'>; permissions: { canPost: boolean } }>(`/v1/spaces/${spaceId}`),
    apiGet<{ drafts: AssistantDraft[] }>(`/v1/spaces/${spaceId}/assistant/drafts`),
  ]);
  const all = (accounts.ok ? accounts.data.accounts : []).filter((a) => !a.isGroup && !a.archived);
  const payers = all.filter((a) => a.moneyKind).map((a) => ({ id: a.id, label: accountName(a, m.accountNames) }));
  const categories = all.filter((a) => a.type === 'expense').map((a) => ({ id: a.id, label: accountName(a, m.accountNames) }));
  const canPost = detail.ok && detail.data.permissions.canPost;
  const d = about.ok ? about.data.disclosure : null;
  const q = await searchParams;
  const initial = (EXPLAINABLE_FIGURES as readonly string[]).includes(String(q.cifra)) ? (q.cifra as ExplainableFigure) : 'net_worth';
  const options = (accounts.ok ? accounts.data.accounts : [])
    .filter((a) => !a.isGroup && !a.archived && (a.type === 'asset' || a.type === 'liability'))
    .map((a) => ({ id: a.id, label: accountName(a, m.accountNames) }));
  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
      </div>
      {/* FR-316: who is talking, what it sees and what it cannot do — always first. */}
      <section className="card wide-card stack" aria-labelledby="about-title">
        <h2 id="about-title">{t.about.title}</h2>
        <p>{d?.model ? t.about.isAssistantModel.replace('{model}', 'Claude') : t.about.isAssistant}</p>
        <h3>{t.about.sees}</h3>
        <ul>
          {(d?.sees ?? []).map((k) => (
            <li key={k}>{t.sees[k as keyof typeof t.sees]}</li>
          ))}
        </ul>
        <h3>{t.about.cannot}</h3>
        <ul>
          {(d?.cannot ?? []).map((k) => (
            <li key={k}>{t.cannot[k as keyof typeof t.cannot]}</li>
          ))}
        </ul>
        {d && !d.available && <p className="notice notice-info">{t.about.unavailable}</p>}
      </section>
      {d && <ExplainFigure spaceId={spaceId} accounts={options} initial={initial} locale={locale} names={m.accountNames as unknown as Record<string, string>} m={t} />}
      {d && canPost && detail.ok && (
        <AssistantDrafts spaceId={spaceId} initial={drafts.ok ? drafts.data.drafts : []} payers={payers} categories={categories} currency={detail.data.space.functionalCurrency} locale={locale} m={t} />
      )}
      {d && <RuleQuestion spaceId={spaceId} locale={locale} m={t} />}
    </div>
  );
}
