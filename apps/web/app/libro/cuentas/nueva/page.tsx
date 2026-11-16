import { redirect } from 'next/navigation';
import { NewAccountForm } from '@/components/NewAccountForm';
import { MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canAddAccounts: boolean };
}

export default async function NewAccountPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${session.activeSpaceId}`);
  if (!detail.ok || !detail.data.permissions.canAddAccounts) redirect('/libro');
  const locale = await getLocale();
  const { space } = detail.data;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  return (
    <div className="auth">
      <NewAccountForm
        spaceId={space.id}
        currency={space.functionalCurrency}
        privateToMe={space.kind === 'household'}
        foreignAllowed={space.kind === 'business'}
        today={today}
        locale={locale}
        m={MESSAGES[locale].moneyAccounts}
      />
    </div>
  );
}
