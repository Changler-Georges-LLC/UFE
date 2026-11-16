import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AdvanceForm, MemberOwed } from '@/components/AdvanceControls';
import { ContributionForm } from '@/components/ContributionControls';
import { type MemberShareBalance, MemberShareRow, WindowSetting } from '@/components/ShareControls';
import { type ContributionMonth, householdMoney, type MemberBalance, ownSharedMoney } from '@/lib/household';
import { format, MESSAGES } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import { spendCategories } from '@/lib/spending';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean; canManageAccounts: boolean };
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
  const [accountsRes, membersRes, contributionsRes, othersRes, sharesRes, windowRes] = await Promise.all([
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ members: MemberBalance[] }>(`/v1/spaces/${spaceId}/member-advances`),
    apiGet<ContributionMonth>(`/v1/spaces/${spaceId}/contributions`),
    apiGet<{ members: { userId: string; email: string }[] }>(`/v1/spaces/${spaceId}/share-with`),
    apiGet<{ members: MemberShareBalance[] }>(`/v1/spaces/${spaceId}/member-shares`),
    apiGet<{ windowDays: number }>(`/v1/spaces/${spaceId}/shared-bills/settings`),
  ]);
  if (!accountsRes.ok || !membersRes.ok) redirect('/inicio');
  const accounts = accountsRes.data.accounts;
  const members = membersRes.data.members;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const tc = t.contributions;
  const contributions = contributionsRes.ok ? contributionsRes.data : null;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const monthName = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${today.slice(0, 7)}-01T00:00:00Z`),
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

      <div className="dash-grid">
        <div className="stack-lg">
          {/* US-036 / FR-073: what members put in this month — the household's money, never its income. */}
          {contributions && (
            <section className="card wide-card" aria-labelledby="contributions-title">
              <div className="card-head">
                <h2 id="contributions-title">{format(tc.title, { month: monthName })}</h2>
                <span className="num">{money(contributions.totalMinor)}</span>
              </div>
              <p className="hint-text">{tc.lead}</p>
              {contributions.members.length === 0 ? (
                <p className="hint-text">{tc.empty}</p>
              ) : (
                <ul className="entries">
                  {contributions.members.map((c) => (
                    <li key={c.userId} className="entry-row">
                      <span className="entry-main">
                        <span className="person-name">
                          {c.userId === session.user.id ? tc.you : c.email}
                          {c.former && <span className="tag">{t.shares.former}</span>}
                        </span>
                        <span className="hint-text">{format(tc.allTime, { amount: money(c.allTimeMinor) })}</span>
                      </span>
                      <span className="num entry-amount">{money(c.monthMinor)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {/* US-039 / AC-07.6: each member's shares of shared bills, carried as what they owe the household. */}
          {sharesRes.ok && sharesRes.data.members.length > 0 && (
            <section className="card wide-card" aria-labelledby="shares-title">
              <h2 id="shares-title">{t.shares.title}</h2>
              <p className="hint-text">{t.shares.lead}</p>
              <ul className="entries">
                {sharesRes.data.members.map((s) => (
                  <MemberShareRow
                    key={s.userId}
                    spaceId={spaceId}
                    member={s}
                    isMe={s.userId === session.user.id}
                    into={householdMoney(accounts).filter((a) => a.moneyKind !== 'credit_card')}
                    currency={space.functionalCurrency}
                    today={today}
                    locale={locale}
                    canPay={permissions.canPost}
                    m={t.shares}
                    names={m.accountNames}
                  />
                ))}
              </ul>
            </section>
          )}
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
            <ContributionForm
              spaceId={spaceId}
              me={{ userId: session.user.id, email: session.user.email }}
              members={othersRes.ok ? othersRes.data.members : []}
              into={householdMoney(accounts).filter((a) => a.moneyKind !== 'credit_card')}
              ownShared={ownSharedMoney(accounts, session.user.id)}
              currency={space.functionalCurrency}
              today={today}
              locale={locale}
              m={tc}
              names={m.accountNames}
            />
            {permissions.canManageAccounts && windowRes.ok && <WindowSetting spaceId={spaceId} windowDays={windowRes.data.windowDays} m={t.shares} />}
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
