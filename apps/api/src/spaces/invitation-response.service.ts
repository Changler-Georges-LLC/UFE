import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { hashToken } from '../auth/credentials';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { EntitlementsService } from '../commercial/entitlements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { accessAudit, Invitation, invitations, memberships, Role, Space, spaces, User, users } from '../db/schema';

/** What the invitee sees before choosing; `state` folds expiry into the status. */
export interface InvitationPreview {
  email: string;
  role: Role;
  spaceKind: Space['kind'];
  spaceName: string | null;
  inviterEmail: string;
  expiresAt: string;
  state: 'pending' | 'expired' | 'accepted' | 'declined' | 'revoked';
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

const invalid = () => new AppError(HttpStatus.BAD_REQUEST, 'invitation_invalid', 'This invitation link is not valid.');

/**
 * US-008: the invitee's side. The token in the email proves the invitation is theirs to answer;
 * accepting additionally requires being signed in as the invited email.
 */
@Injectable()
export class InvitationResponseService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly entitlements: EntitlementsService,
    private readonly notifications: NotificationsService,
  ) {}

  async preview(token: string): Promise<InvitationPreview> {
    const [row] = await this.db
      .select({ invitation: invitations, space: spaces, inviter: users })
      .from(invitations)
      .innerJoin(spaces, eq(spaces.id, invitations.spaceId))
      .innerJoin(users, eq(users.id, invitations.invitedByUserId))
      .where(eq(invitations.tokenHash, hashToken(token)));
    if (!row) throw invalid();
    return {
      email: row.invitation.email,
      role: row.invitation.role,
      spaceKind: row.space.kind,
      spaceName: row.space.name,
      inviterEmail: row.inviter.email,
      expiresAt: row.invitation.expiresAt.toISOString(),
      state: this.state(row.invitation),
    };
  }

  /** Accepting creates (or restores) the membership with the invited role, in one transaction. */
  async accept(token: string, user: User): Promise<{ spaceId: string; role: Role }> {
    // US-079 / AC-14.3: on Gratis a household (or business) is one person's — an invitation sent during
    // the trial cannot add a member once it is over. Checked before the transaction, as the guard would.
    const [pending] = await this.db.select({ spaceId: invitations.spaceId }).from(invitations).where(eq(invitations.tokenHash, hashToken(token)));
    if (pending) await this.entitlements.require(pending.spaceId, 'members');
    const accepted = await this.db.transaction(async (tx) => {
      const invitation = await this.lockOpen(tx, token);
      if (invitation.email !== user.email) {
        throw new AppError(
          HttpStatus.FORBIDDEN,
          'invitation_email_mismatch',
          'This invitation was sent to a different email address.',
        );
      }

      const now = this.clock.now();
      const seatEnds = invitation.role === 'professional' ? new Date(now.getTime() + (invitation.seatDays ?? 90) * 86_400_000) : null;
      const [existing] = await tx
        .select()
        .from(memberships)
        .where(and(eq(memberships.spaceId, invitation.spaceId), eq(memberships.userId, user.id)));
      if (existing?.status === 'active') {
        throw new AppError(HttpStatus.CONFLICT, 'already_member', 'You are already a member of this space.');
      }
      if (existing) {
        // A former member comes back with the role of this invitation, not the old one.
        await tx
          .update(memberships)
          .set({ status: 'active', role: invitation.role, createdAt: now, removedAt: null, removedByUserId: null, seatExpiresAt: seatEnds })
          .where(eq(memberships.id, existing.id));
      } else {
        await tx
          .insert(memberships)
          .values({ spaceId: invitation.spaceId, userId: user.id, role: invitation.role, createdAt: now, seatExpiresAt: seatEnds });
      }
      // E31 / FR-306: a professional seat starts its count on acceptance, and the grant is in the access log.
      if (seatEnds) {
        const [seat] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.spaceId, invitation.spaceId), eq(memberships.userId, user.id)));
        await tx.insert(accessAudit).values({ userId: user.id, spaceId: invitation.spaceId, targetKind: 'seat', targetId: seat!.id, action: 'accept', outcome: 'granted', seatExpiresAt: seatEnds });
      }

      await tx
        .update(invitations)
        .set({ status: 'accepted', respondedAt: now })
        .where(eq(invitations.id, invitation.id));
      return { spaceId: invitation.spaceId, role: invitation.role };
    });
    // US-083: the space's owner hears that someone joined — once, and is taken to its members.
    const [space] = await this.db.select({ ownerId: spaces.ownerUserId, name: spaces.name }).from(spaces).where(eq(spaces.id, accepted.spaceId));
    if (space && space.ownerId !== user.id) {
      await this.notifications.notify({
        userId: space.ownerId,
        eventKey: `joined:${accepted.spaceId}:${user.id}:${this.clock.now().toISOString()}`,
        kind: 'member_joined',
        spaceId: accepted.spaceId,
        href: `/espacios/${accepted.spaceId}/miembros`,
        details: { email: user.email, role: accepted.role, space: space.name ?? '' },
      });
    }
    return accepted;
  }

  /** Declining needs only the link: someone without an account can still say no. */
  async decline(token: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const invitation = await this.lockOpen(tx, token);
      await tx
        .update(invitations)
        .set({ status: 'declined', respondedAt: this.clock.now() })
        .where(eq(invitations.id, invitation.id));
    });
  }

  private async lockOpen(tx: Tx, token: string): Promise<Invitation> {
    const [invitation] = await tx
      .select()
      .from(invitations)
      .where(eq(invitations.tokenHash, hashToken(token)))
      .for('update');
    if (!invitation) throw invalid();
    const state = this.state(invitation);
    if (state === 'expired' || state === 'revoked') {
      throw new AppError(HttpStatus.GONE, `invitation_${state}`, `This invitation is ${state}.`);
    }
    if (state !== 'pending') {
      throw new AppError(HttpStatus.CONFLICT, 'invitation_already_answered', 'This invitation was already answered.', {
        state,
      });
    }
    return invitation;
  }

  private state(invitation: Invitation): InvitationPreview['state'] {
    if (invitation.status === 'pending' && invitation.expiresAt.getTime() <= this.clock.now().getTime()) {
      return 'expired';
    }
    return invitation.status;
  }
}
