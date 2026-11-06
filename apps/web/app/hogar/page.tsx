import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AdvanceForm, MemberOwed } from '@/components/AdvanceControls';
import { householdMoney, type MemberBalance } from '@/lib/household';
import { MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import { spendCategories } from '@/lib/spending';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * US-035 / FR-074, FR-075: household bills members paid with their own money, what the household
 * owes each of them, and paying it back — generosity kept as a payable, not lost.
 */
export default async function HouseholdPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.household;

  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'household') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [accountsRes, membersRes] = await Promise.all([
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ members: MemberBalance[] }>(`/v1/spaces/${spaceId}/member-advances`),
  ]);
  if (!accountsRes.ok || !membersRes.ok) redirect('/inicio');
  const accounts = accountsRes.data.accounts;
  const members = membersRes.data.members;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());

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
          {members.length === 0 && (
            <section className="card wide-card">
              <p className="hint-text">{t.empty}</p>
            </section>
          )}
          {members.map((member) => (
            <MemberOwed
              key={member.userId}
              spaceId={spaceId}
              member={member}
              isMe={member.userId === session.user.id}
              accounts={accounts}
              from={householdMoney(accounts)}
              currency={space.functionalCurrency}
              today={today}
              locale={locale}
              canPay={permissions.canPost}
              m={t}
              names={m.accountNames}
            />
          ))}
        </div>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <AdvanceForm
              spaceId={spaceId}
              categories={spendCategories(accounts)}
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
