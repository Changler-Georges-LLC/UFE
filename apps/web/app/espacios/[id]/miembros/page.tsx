import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ExtendSeat } from '@/components/ExtendSeat';
import { InviteForm } from '@/components/InviteForm';
import { RemoveMemberButton } from '@/components/RemoveMemberButton';
import { RevokeInvitationButton } from '@/components/RevokeInvitationButton';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

type Role = 'owner' | 'administrator' | 'contributor' | 'viewer' | 'professional' | 'support';
type InvitableRole = Exclude<Role, 'owner' | 'support'>;

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canInvite: boolean; assignableRoles: InvitableRole[] };
}
interface Member {
  userId: string;
  email: string;
  role: Role;
  since: string;
  seatExpiresAt: string | null;
  canRemove: boolean;
}
interface Invitation {
  id: string;
  email: string;
  role: InvitableRole;
  expiresAt: string;
}

/** US-007: who is in a space, who is invited, and the form to invite someone. */
export default async function MembersPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const { id } = await params;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.members;

  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${encodeURIComponent(id)}`);
  if (!detail.ok) notFound();
  const { space, permissions } = detail.data;
  const name = space.kind === 'personal' ? m.spaceKinds.personal : (space.name ?? '');
  const dateFmt = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, {
    dateStyle: 'long',
    timeZone: 'America/Santo_Domingo',
  });

  const [members, pending] = permissions.canInvite
    ? await Promise.all([
        apiGet<{ members: Member[] }>(`/v1/spaces/${space.id}/members`),
        apiGet<{ invitations: Invitation[] }>(`/v1/spaces/${space.id}/invitations`),
      ])
    : [null, null];

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{format(t.title, { name })}</h1>
      </div>

      {space.kind === 'personal' ? (
        <div className="notice notice-info">{t.personal}</div>
      ) : !permissions.canInvite ? (
        <div className="notice notice-info">{t.readOnly}</div>
      ) : (
        <div className="dash-grid">
          <div className="stack-lg">
            <section className="card wide-card" aria-labelledby="members-title">
              <h2 id="members-title">{t.membersTitle}</h2>
              <ul className="people">
                {members?.ok &&
                  members.data.members.map((member) => (
                    <li key={member.userId} className="person-row">
                      <span className="avatar" aria-hidden="true">
                        {member.email.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="person">
                        <span className="person-name">
                          {member.email}
                          {member.userId === session.user.id && <span className="tag">{t.you}</span>}
                        </span>
                        <span className="hint-text">{format(t.since, { date: dateFmt.format(new Date(member.since)) })}</span>
                        {member.seatExpiresAt && (
                          // E31 / FR-306: a professional seat's end, always in sight.
                          <span className={`hint-text${new Date(member.seatExpiresAt) <= new Date() ? ' budget-over' : ''}`}>
                            {format(new Date(member.seatExpiresAt) <= new Date() ? t.seat.ended : t.seat.until, { date: dateFmt.format(new Date(member.seatExpiresAt)) })}
                          </span>
                        )}
                      </span>
                      <span className="role-tag">{t.roles[member.role]}</span>
                      {member.canRemove && member.seatExpiresAt && <ExtendSeat spaceId={space.id} userId={member.userId} m={t} />}
                      {member.canRemove && (
                        <RemoveMemberButton spaceId={space.id} userId={member.userId} email={member.email} m={t} />
                      )}
                    </li>
                  ))}
              </ul>
              {space.role === 'owner' && space.id === session.activeSpaceId && (
                <Link href="/accesos" className="btn btn-ghost btn-small">
                  {t.seat.accessLog}
                </Link>
              )}
            </section>

            <section className="card wide-card" aria-labelledby="pending-title">
              <h2 id="pending-title">{t.pendingTitle}</h2>
              {pending?.ok && pending.data.invitations.length > 0 ? (
                <ul className="people">
                  {pending.data.invitations.map((inv) => (
                    <li key={inv.id}>
                      <span className="avatar avatar-pending" aria-hidden="true">
                        {inv.email.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="person">
                        <span className="person-name">{inv.email}</span>
                        <span className="hint-text">
                          {t.roles[inv.role]} · {format(t.expires, { date: dateFmt.format(new Date(inv.expiresAt)) })}
                        </span>
                      </span>
                      <RevokeInvitationButton spaceId={space.id} invitationId={inv.id} label={t.revoke} working={t.revoking} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="hint-text">{t.pendingEmpty}</p>
              )}
            </section>
          </div>

          <InviteForm spaceId={space.id} roles={permissions.assignableRoles} m={t} />
        </div>
      )}
    </div>
  );
}
