import Link from 'next/link';
import { redirect } from 'next/navigation';
import { GoalCard, GoalForm } from '@/components/GoalControls';
import { type Commitments, type GoalView, openEmergencyFund } from '@/lib/goals';
import { MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-028: goals with a target and a date — paused, achieved, set aside or reopened, history intact. */
export default async function GoalsPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.goals;

  const [detail, accountsRes, goalsRes, commitmentsRes] = await Promise.all([
    apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ goals: GoalView[] }>(`/v1/spaces/${spaceId}/goals`),
    apiGet<{ commitments: Commitments }>(`/v1/spaces/${spaceId}/goals/commitments`),
  ]);
  if (!detail.ok || !accountsRes.ok || !goalsRes.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const accounts = accountsRes.data.accounts;
  const list = goalsRes.data.goals;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const used = list.filter((g) => (g.status === 'active' || g.status === 'paused') && g.linkedAccountId).map((g) => g.linkedAccountId!);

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
          {list.length === 0 && (
            <section className="card wide-card">
              <p className="hint-text">{t.empty}</p>
            </section>
          )}
          {list.map((g) => (
            <GoalCard
              key={g.id}
              spaceId={spaceId}
              goal={g}
              accounts={accounts}
              currency={space.functionalCurrency}
              locale={locale}
              canEdit={permissions.canPost}
              m={t}
              names={m.accountNames}
              tr={m.treatments}
            />
          ))}
        </div>

        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <GoalForm
              spaceId={spaceId}
              accounts={accounts}
              usedAccountIds={used}
              commitments={commitmentsRes.ok ? commitmentsRes.data.commitments : { monthlyMinor: '0', lines: [] }}
              hasEmergencyFund={openEmergencyFund(list) !== undefined}
              currency={space.functionalCurrency}
              today={today}
              locale={locale}
              m={t}
              names={m.accountNames}
            />
          </div>
        )}
      </div>
    </div>
  );
}
