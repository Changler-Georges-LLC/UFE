import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { memberships, notifications, type NotificationKind, sessions, spaces } from '../db/schema';

export interface NotifyInput {
  userId: string;
  eventKey: string;
  kind: NotificationKind;
  spaceId: string | null;
  href: string;
  details: Record<string, string>;
}

export interface NotificationView {
  id: string;
  kind: NotificationKind;
  space: { id: string; kind: string; name: string | null } | null;
  href: string;
  details: Record<string, string>;
  createdAt: string;
  read: boolean;
}

/**
 * US-083 / FR-170, FR-172, AC-15.4, AC-15.5: notifications, from events, once each. Delivery is an
 * insert that a second attempt cannot repeat; opening one marks it read, moves the person into its
 * space, and hands back where the object is.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  /** FR-172: once per event per person — the same event again is nothing. Returns whether it was new. */
  async notify(input: NotifyInput): Promise<boolean> {
    const [row] = await this.db
      .insert(notifications)
      .values({ userId: input.userId, subjectSpaceId: input.spaceId, eventKey: input.eventKey, kind: input.kind, href: input.href, details: input.details, createdAt: this.clock.now() })
      .onConflictDoNothing()
      .returning({ id: notifications.id });
    return Boolean(row);
  }

  /** Across every space the person is still in, and what is theirs alone; newest first. */
  async list(userId: string, limit = 50): Promise<{ notifications: NotificationView[]; unread: number }> {
    const rows = await this.db
      .select({ n: notifications, space: { id: spaces.id, kind: spaces.kind, name: spaces.name } })
      .from(notifications)
      .leftJoin(spaces, eq(spaces.id, notifications.subjectSpaceId))
      .where(and(eq(notifications.userId, userId), this.stillTheirs(userId)))
      .orderBy(desc(notifications.createdAt))
      .limit(limit);
    return {
      notifications: rows.map(({ n, space }) => ({
        id: n.id,
        kind: n.kind,
        space: space?.id ? space : null,
        href: n.href,
        details: n.details,
        createdAt: n.createdAt.toISOString(),
        read: n.readAt !== null,
      })),
      unread: await this.unread(userId),
    };
  }

  async unread(userId: string): Promise<number> {
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), this.stillTheirs(userId)));
    return row?.n ?? 0;
  }

  /** AC-15.4: opened — read, the person moved into its space, and the way to the object. */
  async open(userId: string, sessionId: string, id: string): Promise<{ href: string; spaceId: string | null }> {
    const [n] = await this.db.select().from(notifications).where(and(eq(notifications.id, id), eq(notifications.userId, userId), this.stillTheirs(userId)));
    if (!n) throw new AppError(HttpStatus.NOT_FOUND, 'notification_not_found', 'No such notification.');
    if (!n.readAt) await this.db.update(notifications).set({ readAt: this.clock.now() }).where(eq(notifications.id, id));
    // FR-006: the active space is part of the session — the object is opened where it lives.
    if (n.subjectSpaceId) await this.db.update(sessions).set({ activeSpaceId: n.subjectSpaceId }).where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
    return { href: n.href, spaceId: n.subjectSpaceId };
  }

  async readAll(userId: string): Promise<void> {
    await this.db.update(notifications).set({ readAt: this.clock.now() }).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  }

  /** A notice about a space the person has left is no longer theirs to see. */
  private stillTheirs(userId: string) {
    return sql`(${notifications.subjectSpaceId} is null or exists (select 1 from ${memberships} m where m.space_id = ${notifications.subjectSpaceId} and m.user_id = ${userId} and m.status = 'active'))`;
  }
}
