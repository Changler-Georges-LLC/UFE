import { InvitationCard, type InvitationPreview } from '@/components/InvitationCard';
import { MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiPostPublic, getCurrentSession } from '@/lib/session.server';

/** US-008: where the invitation email lands. The token is read here and never stored. */
export default async function InvitationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await searchParams).token;
  const token = typeof raw === 'string' && raw.length >= 20 ? raw : null;
  const [locale, session] = await Promise.all([getLocale(), getCurrentSession()]);
  const m = MESSAGES[locale];

  const result = token
    ? await apiPostPublic<{ invitation: InvitationPreview }>('/v1/invitations/preview', { token })
    : null;

  return (
    <div className="auth">
      <InvitationCard
        token={token}
        invitation={result?.ok ? result.data.invitation : null}
        signedInEmail={session?.user.email ?? null}
        locale={locale}
        m={m.invitation}
        roles={m.members.roles}
        spaceKinds={m.spaceKinds}
      />
    </div>
  );
}
