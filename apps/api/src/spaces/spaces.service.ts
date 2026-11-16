import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { Action, can } from '../authz/permissions';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { seedChart } from '../ledger/chart';
import { startTrial } from '../commercial/entitlements.service';
import { accessAudit, Membership, memberships, Role, Space, SpaceKind, spaces } from '../db/schema';

type Executor = Pick<Database, 'insert' | 'select' | 'execute'>;

export interface SpaceView {
  id: string;
  kind: Space['kind'];
  name: string | null;
  functionalCurrency: string;
  timezone: string;
  role: Role;
  /** E31 / FR-306: when a professional seat ends; null for every other role. */
  seatExpiresAt: string | null;
}

const toView = (space: Space, membership: Membership): SpaceView => ({
  id: space.id,
  kind: space.kind,
  name: space.name,
  functionalCurrency: space.functionalCurrency,
  timezone: space.timezone,
  role: membership.role,
  seatExpiresAt: membership.seatExpiresAt?.toISOString() ?? null,
});

@Injectable()
export class SpacesService {
  private readonly logger = new Logger('Access');

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  /** FR-004: called inside the registration transaction, so an account never exists without one. */
  async createPersonalSpace(db: Executor, userId: string, now: Date): Promise<Space> {
    // US-067: the person registering is who the audit trail names for everything set up here.
    await db.execute(sql`select set_config('app.actor_id', ${userId}, true)`);
    const [space] = await db
      .insert(spaces)
      .values({ kind: 'personal', ownerUserId: userId, createdAt: now })
      .returning();
    if (!space) throw new Error('personal space was not created');
    await db.insert(memberships).values({ spaceId: space.id, userId, role: 'owner', createdAt: now });
    // US-033: the chart is private to its owner, and Postgres shows a private row only to its owner —
    // so for the rest of this transaction the database answers as the person just registered.
    await db.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    await seedChart(db, space, now);
    await startTrial(db, space.id, 'personal', now);
    return space;
  }

  /**
   * FR-005: a user may hold any number of spaces; each is a separate container with its own books.
   * The creator becomes the only member, so nothing is shared until someone is invited (FR-069).
   */
  async createSharedSpace(
    userId: string,
    input: { kind: Exclude<SpaceKind, 'personal'>; name: string },
    now: Date,
  ): Promise<SpaceView> {
    return this.db.transaction(async (tx) => {
      const [space] = await tx
        .insert(spaces)
        .values({ kind: input.kind, name: input.name, ownerUserId: userId, createdAt: now })
        .returning();
      if (!space) throw new Error('space was not created');
      const [membership] = await tx
        .insert(memberships)
        .values({ spaceId: space.id, userId, role: 'owner', createdAt: now })
        .returning();
      await seedChart(tx, space, now);
      await startTrial(tx, space.id, space.kind, now);
      return toView(space, membership!);
    });
  }

  /** Membership first, then the role matrix. Both refusals look the same to the caller. */
  /** The kind of a space, for rules that differ between personal and shared books. */
  async kindOf(spaceId: string): Promise<SpaceKind> {
    const [row] = await this.db.select({ kind: spaces.kind }).from(spaces).where(eq(spaces.id, spaceId));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'space_not_found', 'No such space.');
    return row.kind;
  }

  async requirePermission(userId: string, spaceId: string, action: Action): Promise<SpaceView> {
    const space = await this.requireMembership(userId, spaceId);
    if (!can(space.role, action)) {
      this.logger.warn(`forbidden action=${action} user=${userId} space=${spaceId} role=${space.role}`);
      throw new AppError(HttpStatus.FORBIDDEN, 'forbidden', 'You do not have access to this space.');
    }
    return space;
  }

  async isActiveMember(userId: string, spaceId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.userId, userId), eq(memberships.spaceId, spaceId), eq(memberships.status, 'active')));
    return Boolean(row);
  }

  async personalSpaceId(userId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.ownerUserId, userId), eq(spaces.kind, 'personal')));
    return row?.id ?? null;
  }

  /** Only spaces the user is an active member of exist, as far as they can tell (AC-01.6). */
  async listForUser(userId: string): Promise<SpaceView[]> {
    const rows = await this.db
      .select({ space: spaces, membership: memberships })
      .from(memberships)
      .innerJoin(spaces, eq(spaces.id, memberships.spaceId))
      .where(and(eq(memberships.userId, userId), eq(memberships.status, 'active'), or(isNull(memberships.seatExpiresAt), gt(memberships.seatExpiresAt, this.clock.now()))))
      // Your own personal space first, then the others in the order you joined them.
      .orderBy(sql`case when ${spaces.kind} = 'personal' then 0 else 1 end`, asc(memberships.createdAt));
    return rows.map((r) => toView(r.space, r.membership));
  }

  /**
   * FR-009: membership is resolved on the server before any data is read. A space that does not
   * exist and one the user may not see get the same answer, so ids cannot be probed (AC-01.4).
   */
  async requireMembership(userId: string, spaceId: string): Promise<SpaceView> {
    const [row] = await this.db
      .select({ space: spaces, membership: memberships })
      .from(memberships)
      .innerJoin(spaces, eq(spaces.id, memberships.spaceId))
      .where(and(eq(memberships.userId, userId), eq(memberships.spaceId, spaceId), eq(memberships.status, 'active')));
    if (!row) {
      // Recorded until the audit stream (DEV-007/DEV-010) takes it over.
      this.logger.warn(`forbidden space access user=${userId} space=${spaceId}`);
      await this.recordPersonalRefusal(userId, spaceId);
      throw new AppError(HttpStatus.FORBIDDEN, 'forbidden', 'You do not have access to this space.');
    }
    // E31 / FR-306 / AC-31.2: a professional seat ends by itself. The first request after it does is
    // refused and written once to the owner's access log.
    const ends = row.membership.seatExpiresAt;
    if (ends && ends <= this.clock.now()) {
      await this.db
        .insert(accessAudit)
        .values({ userId, spaceId, targetKind: 'seat', targetId: row.membership.id, action: 'request', outcome: 'expired', seatExpiresAt: ends })
        .onConflictDoNothing();
      throw new AppError(HttpStatus.FORBIDDEN, 'seat_expired', 'Your access to this space has ended. Its owner can extend it.');
    }
    return toView(row.space, row.membership);
  }

  /**
   * E31 / FR-310 / AC-31.4: someone who holds a professional seat with a person, asking for that person's
   * personal space, is refused like anyone else — and the attempt is written to that space's access log,
   * for its owner to see. A professional never reaches a personal space, whatever the seat allows.
   */
  private async recordPersonalRefusal(userId: string, spaceId: string): Promise<void> {
    const [target] = await this.db.select({ kind: spaces.kind, ownerUserId: spaces.ownerUserId }).from(spaces).where(eq(spaces.id, spaceId));
    if (target?.kind !== 'personal' || target.ownerUserId === userId) return;
    const [seat] = await this.db
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(spaces, eq(spaces.id, memberships.spaceId))
      .where(and(eq(memberships.userId, userId), eq(memberships.role, 'professional'), eq(spaces.ownerUserId, target.ownerUserId)))
      .limit(1);
    if (seat) await this.db.insert(accessAudit).values({ userId, spaceId, targetKind: 'space', targetId: spaceId, action: 'read' });
  }
}
