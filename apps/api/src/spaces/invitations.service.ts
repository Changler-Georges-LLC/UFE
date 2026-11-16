import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { DEFAULT_LOCALE, isLocale } from '@ufe/shared';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { generateToken, hashToken, normalizeEmail } from '../auth/credentials';
import { canRemove, invitableRoles } from '../authz/permissions';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { ENV, Env } from '../config/env';
import { Database, DB } from '../db/database';
import { accessAudit, Invitation, invitations, memberships, Role, User, users } from '../db/schema';
import { MailQueue } from '../mail/mail-queue';
import { SpacesService } from './spaces.service';
import { onDeparture } from '../household/departure';

type InvitableRole = 'administrator' | 'contributor' | 'viewer' | 'professional';

/** E31 / FR-306: a professional seat lasts this long unless the owner says otherwise. */
export const DEFAULT_SEAT_DAYS = 90;
export const MAX_SEAT_DAYS = 365;

export interface InvitationView {
  id: string;
  email: string;
  role: Role;
  status: Invitation['status'];
  expiresAt: string;
  createdAt: string;
  /** For a professional: how many days the seat lasts once accepted. */
  seatDays: number | null;
}

export interface MemberView {
  userId: string;
  email: string;
  role: Role;
  since: string;
  /** E31 / FR-306: when a professional seat ends; null for every other role. */
  seatExpiresAt: string | null;
  /** Whether the caller may remove this member; the API checks again on removal. */
  canRemove: boolean;
}

const toView = (i: Invitation): InvitationView => ({
  id: i.id,
  email: i.email,
  role: i.role,
  status: i.status,
  expiresAt: i.expiresAt.toISOString(),
  createdAt: i.createdAt.toISOString(),
  seatDays: i.seatDays,
});

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

@Injectable()
export class InvitationsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly clock: Clock,
    private readonly mail: MailQueue,
    private readonly spaces: SpacesService,
  ) {}

  /**
   * US-007 / FR-007. Creates (or refreshes) a pending invitation and emails a link to accept it.
   * Nothing is granted here: the invitee gains access only by accepting (US-008).
   */
  async invite(inviter: User, spaceId: string, input: { email: string; role: InvitableRole; seatDays?: number }): Promise<InvitationView> {
    const space = await this.spaces.requirePermission(inviter.id, spaceId, 'space.invite');
    if (space.kind === 'personal') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'personal_space_not_shareable', 'A personal space cannot be shared.');
    }
    if (!invitableRoles(space.role, space.kind).includes(input.role)) {
      throw new AppError(HttpStatus.FORBIDDEN, 'role_not_assignable', 'You cannot invite someone with this role here.', {
        assignable: invitableRoles(space.role, space.kind),
      });
    }

    if (input.seatDays !== undefined && input.role !== 'professional') {
      throw new AppError(HttpStatus.BAD_REQUEST, 'seat_days_professional_only', 'Only a professional seat has a length.');
    }

    const email = normalizeEmail(input.email);
    const [existingUser] = await this.db.select().from(users).where(eq(users.email, email));
    if (existingUser && (await this.spaces.isActiveMember(existingUser.id, spaceId))) {
      throw new AppError(HttpStatus.CONFLICT, 'already_member', 'This person is already a member of the space.');
    }

    const now = this.clock.now();
    const token = generateToken();
    const expiresAt = new Date(now.getTime() + this.env.INVITATION_TTL_DAYS * 86_400_000);
    const values = {
      role: input.role,
      seatDays: input.role === 'professional' ? (input.seatDays ?? DEFAULT_SEAT_DAYS) : null,
      invitedByUserId: inviter.id,
      tokenHash: hashToken(token),
      expiresAt,
      createdAt: now,
    };

    // Inviting the same person again replaces the open invitation: new link, new role, new expiry.
    const invitation = await this.db.transaction(async (tx) => {
      const [refreshed] = await tx
        .update(invitations)
        .set(values)
        .where(and(eq(invitations.spaceId, spaceId), eq(invitations.email, email), eq(invitations.status, 'pending')))
        .returning();
      if (refreshed) return refreshed;
      const [created] = await tx.insert(invitations).values({ ...values, spaceId, email }).returning();
      return created!;
    });

    // Written in the invitee's language when they already have an account, else the inviter's.
    const locale = [existingUser?.locale, inviter.locale].find(isLocale) ?? DEFAULT_LOCALE;
    await this.mail.enqueue({
      kind: 'space-invitation',
      to: email,
      locale,
      inviterEmail: inviter.email,
      spaceKind: space.kind,
      spaceName: space.name ?? '',
      role: input.role,
      acceptUrl: `${this.env.WEB_URL}/invitacion?token=${encodeURIComponent(token)}`,
      expiresAt: expiresAt.toISOString(),
    });

    return toView(invitation);
  }

  /** Open invitations that can still be accepted. */
  async listPending(userId: string, spaceId: string): Promise<InvitationView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'space.invite');
    const rows = await this.db
      .select()
      .from(invitations)
      .where(
        and(
          eq(invitations.spaceId, spaceId),
          eq(invitations.status, 'pending'),
          gt(invitations.expiresAt, this.clock.now()),
        ),
      )
      .orderBy(asc(invitations.createdAt));
    return rows.map(toView);
  }

  async revoke(userId: string, spaceId: string, invitationId: string): Promise<void> {
    await this.spaces.requirePermission(userId, spaceId, 'space.invite');
    const [row] = await this.db
      .update(invitations)
      .set({ status: 'revoked', respondedAt: this.clock.now() })
      .where(
        and(eq(invitations.id, invitationId), eq(invitations.spaceId, spaceId), eq(invitations.status, 'pending')),
      )
      .returning({ id: invitations.id });
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'invitation_not_found', 'No open invitation with this id.');
  }

  async listMembers(userId: string, spaceId: string): Promise<MemberView[]> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'space.members.read');
    const rows = await this.db
      .select({ userId: users.id, email: users.email, role: memberships.role, since: memberships.createdAt, seatExpiresAt: memberships.seatExpiresAt })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.spaceId, spaceId), eq(memberships.status, 'active')))
      // The owner first, then everyone in the order they joined.
      .orderBy(sql`case when ${memberships.role} = 'owner' then 0 else 1 end`, asc(memberships.createdAt), asc(users.email));
    return rows.map((r) => ({
      ...r,
      since: r.since.toISOString(),
      seatExpiresAt: r.seatExpiresAt?.toISOString() ?? null,
      canRemove: r.userId !== userId && canRemove(space.role, r.role),
    }));
  }

  /**
   * FR-010 / AC-01.7. Access ends on the member's next request; the membership row stays, marked
   * removed with who and when, so anything they did remains attributed to them. Invitations they
   * sent that are still open die with their authority.
   */
  async removeMember(actor: User, spaceId: string, targetUserId: string): Promise<void> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'space.members.remove');
    if (targetUserId === actor.id) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'cannot_remove_self', 'Leaving a space is not done by removal.');
    }

    await this.db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(memberships)
        .where(
          and(
            eq(memberships.spaceId, spaceId),
            eq(memberships.userId, targetUserId),
            eq(memberships.status, 'active'),
          ),
        )
        .for('update');
      if (!target) {
        throw new AppError(HttpStatus.NOT_FOUND, 'member_not_found', 'No active member with this id in the space.');
      }
      if (target.role === 'owner') {
        throw new AppError(HttpStatus.FORBIDDEN, 'cannot_remove_owner', 'The owner of a space cannot be removed.');
      }
      if (!canRemove(space.role, target.role)) {
        throw new AppError(HttpStatus.FORBIDDEN, 'role_not_removable', 'You cannot remove a member with this role.');
      }

      await this.depart(tx, spaceId, target.id, targetUserId, actor.id);
      // E31 / FR-306: a professional seat revoked before its time, in the owner's access log.
      if (target.role === 'professional') {
        await tx.insert(accessAudit).values({ userId: targetUserId, spaceId, targetKind: 'seat', targetId: target.id, action: 'revoke', outcome: 'revoked', seatExpiresAt: target.seatExpiresAt });
      }
    });
  }

  /**
   * E31 / FR-306: the owner (or an administrator) gives a professional seat a new end — from now, for
   * the days chosen — including one that has already ended. Written to the access log.
   */
  async extendSeat(actor: User, spaceId: string, targetUserId: string, days: number): Promise<MemberView[]> {
    await this.spaces.requirePermission(actor.id, spaceId, 'space.members.remove');
    const ends = new Date(this.clock.now().getTime() + days * 86_400_000);
    await this.db.transaction(async (tx) => {
      const [seat] = await tx
        .update(memberships)
        .set({ seatExpiresAt: ends })
        .where(and(eq(memberships.spaceId, spaceId), eq(memberships.userId, targetUserId), eq(memberships.status, 'active'), eq(memberships.role, 'professional')))
        .returning({ id: memberships.id });
      if (!seat) throw new AppError(HttpStatus.NOT_FOUND, 'seat_not_found', 'No professional seat for this person in the space.');
      await tx.insert(accessAudit).values({ userId: targetUserId, spaceId, targetKind: 'seat', targetId: seat.id, action: 'extend', outcome: 'extended', seatExpiresAt: ends });
    });
    return this.listMembers(actor.id, spaceId);
  }

  /**
   * US-040: a member leaves on their own. Their access ends on their next request, exactly as when
   * removed; what they did stays theirs. The owner hands the space over first; a personal space is
   * not left.
   */
  async leave(actor: User, spaceId: string): Promise<void> {
    const space = await this.spaces.requireMembership(actor.id, spaceId);
    if (space.kind === 'personal') throw new AppError(HttpStatus.BAD_REQUEST, 'cannot_leave_personal', 'Your personal space is yours to keep.');
    if (space.role === 'owner') {
      throw new AppError(HttpStatus.FORBIDDEN, 'owner_cannot_leave', 'The owner of a space cannot leave it.');
    }
    await this.db.transaction(async (tx) => {
      const [me] = await tx
        .select()
        .from(memberships)
        .where(and(eq(memberships.spaceId, spaceId), eq(memberships.userId, actor.id), eq(memberships.status, 'active')))
        .for('update');
      if (!me) throw new AppError(HttpStatus.NOT_FOUND, 'member_not_found', 'You are not a member of this space.');
      await this.depart(tx, spaceId, me.id, actor.id, actor.id);
    });
  }

  /** Ends a membership — marked, never deleted — and what depends on it (US-040). */
  private async depart(tx: Tx, spaceId: string, membershipId: string, userId: string, byUserId: string): Promise<void> {
    const now = this.clock.now();
    await tx.update(memberships).set({ status: 'removed', removedAt: now, removedByUserId: byUserId }).where(eq(memberships.id, membershipId));
    await tx
      .update(invitations)
      .set({ status: 'revoked', respondedAt: now })
      .where(and(eq(invitations.spaceId, spaceId), eq(invitations.invitedByUserId, userId), eq(invitations.status, 'pending')));
    await onDeparture(tx, spaceId, userId);
  }
}
