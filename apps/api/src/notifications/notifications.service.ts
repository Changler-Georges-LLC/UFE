import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  CANNOT_TURN_OFF,
  CATEGORY_OF,
  categoriesFor,
  type DeliveryMode,
  DIGEST_WEEKDAY,
  type Locale,
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from '@ufe/shared';
import { and, asc, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Env, ENV } from '../config/env';
import { Database, DB } from '../db/database';
import { memberships, notificationPreferences, notifications, type NotificationKind, sessions, spaces, users } from '../db/schema';
import { MailQueue } from '../mail/mail-queue';

export interface NotifyInput {
  userId: string;
  eventKey: string;
  kind: Exclude<NotificationKind, 'digest'>;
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
  /** US-084: held for the weekly digest — listed quietly, never counted as unread on its own. */
  delivery: 'instant' | 'digest';
}

export interface SpacePreferences {
  space: { id: string; kind: 'personal' | 'household' | 'business'; name: string | null };
  modes: Partial<Record<NotificationCategory, DeliveryMode>>;
}

/** Dominican time: no daylight saving, always four hours behind UTC. */
const TZ = 'America/Santo_Domingo';
const UTC_OFFSET_HOURS = 4;

const SPACE_WORDS: Record<Locale, { personal: string; household: string; business: string }> = {
  es: { personal: 'Personal', household: 'Hogar', business: 'Negocio' },
  en: { personal: 'Personal', household: 'Household', business: 'Business' },
  fr: { personal: 'Personnel', household: 'Foyer', business: 'Entreprise' },
};

/**
 * US-083 / FR-170, FR-172, AC-15.4, AC-15.5: notifications, from events, once each. Delivery is an
 * insert that a second attempt cannot repeat; opening one marks it read, moves the person into its
 * space, and hands back where the object is.
 *
 * US-084 / FR-171: each person chooses, per space and per category, whether a notice comes right
 * away, waits for the Monday digest, or does not come at all.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly clock: Clock,
    private readonly mail: MailQueue,
  ) {}

  /** FR-172: once per event per person — the same event again is nothing. Returns whether it was new. */
  async notify(input: NotifyInput): Promise<boolean> {
    const mode = await this.modeFor(input.userId, input.spaceId, CATEGORY_OF[input.kind]);
    if (mode === 'off') return false;
    const [row] = await this.db
      .insert(notifications)
      .values({
        userId: input.userId,
        subjectSpaceId: input.spaceId,
        eventKey: input.eventKey,
        kind: input.kind,
        href: input.href,
        details: input.details,
        createdAt: this.clock.now(),
        delivery: mode,
      })
      .onConflictDoNothing()
      .returning({ id: notifications.id });
    return Boolean(row);
  }

  /** What this person chose for this space and category; right away unless they said otherwise. */
  async modeFor(userId: string, spaceId: string | null, category: NotificationCategory): Promise<DeliveryMode> {
    if (!spaceId) return 'instant';
    const [row] = await this.db
      .select({ mode: notificationPreferences.mode })
      .from(notificationPreferences)
      .where(and(eq(notificationPreferences.userId, userId), eq(notificationPreferences.subjectSpaceId, spaceId), eq(notificationPreferences.category, category)));
    const mode = row?.mode ?? 'instant';
    return mode === 'off' && CANNOT_TURN_OFF.includes(category) ? 'digest' : mode;
  }

  /** Across every space the person is still in, and what is theirs alone; newest first. `digest` narrows to one week's digest. */
  async list(userId: string, options: { digest?: string } = {}): Promise<{ notifications: NotificationView[]; unread: number; digest: { weekOf: string } | null }> {
    let digestId: string | null = null;
    if (options.digest) {
      const [d] = await this.db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.userId, userId), eq(notifications.eventKey, `digest:${options.digest}`)));
      if (!d) throw new AppError(HttpStatus.NOT_FOUND, 'notification_not_found', 'No such digest.');
      digestId = d.id;
    }
    const rows = await this.db
      .select({ n: notifications, space: { id: spaces.id, kind: spaces.kind, name: spaces.name } })
      .from(notifications)
      .leftJoin(spaces, eq(spaces.id, notifications.subjectSpaceId))
      .where(and(eq(notifications.userId, userId), this.stillTheirs(userId), digestId ? eq(notifications.digestId, digestId) : undefined))
      .orderBy(desc(notifications.createdAt))
      .limit(digestId ? 500 : 50);
    return {
      notifications: rows.map(({ n, space }) => ({
        id: n.id,
        kind: n.kind,
        space: space?.id ? space : null,
        href: n.href,
        details: n.details,
        createdAt: n.createdAt.toISOString(),
        read: n.readAt !== null,
        delivery: n.delivery,
      })),
      unread: await this.unread(userId),
      digest: digestId ? { weekOf: options.digest! } : null,
    };
  }

  /** Only what came right away, and digests themselves: a held notice does not knock on its own. */
  async unread(userId: string): Promise<number> {
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), eq(notifications.delivery, 'instant'), this.stillTheirs(userId)));
    return row?.n ?? 0;
  }

  /** AC-15.4: opened — read, the person moved into its space, and the way to the object. */
  async open(userId: string, sessionId: string, id: string): Promise<{ href: string; spaceId: string | null }> {
    const [n] = await this.db.select().from(notifications).where(and(eq(notifications.id, id), eq(notifications.userId, userId), this.stillTheirs(userId)));
    if (!n) throw new AppError(HttpStatus.NOT_FOUND, 'notification_not_found', 'No such notification.');
    const now = this.clock.now();
    if (!n.readAt) await this.db.update(notifications).set({ readAt: now }).where(eq(notifications.id, id));
    // A digest read is a week read.
    if (n.kind === 'digest') await this.db.update(notifications).set({ readAt: now }).where(and(eq(notifications.digestId, n.id), isNull(notifications.readAt)));
    // FR-006: the active space is part of the session — the object is opened where it lives.
    if (n.subjectSpaceId) await this.db.update(sessions).set({ activeSpaceId: n.subjectSpaceId }).where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
    return { href: n.href, spaceId: n.subjectSpaceId };
  }

  async readAll(userId: string): Promise<void> {
    await this.db.update(notifications).set({ readAt: this.clock.now() }).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  }

  // --- US-084 preferences -----------------------------------------------------------------------

  /** FR-171: every space the person is in, each with its categories and what was chosen for them. */
  async preferences(userId: string): Promise<{ categories: readonly NotificationCategory[]; cannotTurnOff: readonly NotificationCategory[]; spaces: SpacePreferences[] }> {
    const theirs = await this.db
      .select({ id: spaces.id, kind: spaces.kind, name: spaces.name })
      .from(memberships)
      .innerJoin(spaces, eq(spaces.id, memberships.spaceId))
      .where(and(eq(memberships.userId, userId), eq(memberships.status, 'active')))
      .orderBy(asc(memberships.createdAt));
    const chosen = theirs.length
      ? await this.db
          .select()
          .from(notificationPreferences)
          .where(and(eq(notificationPreferences.userId, userId), inArray(notificationPreferences.subjectSpaceId, theirs.map((s) => s.id))))
      : [];
    return {
      categories: NOTIFICATION_CATEGORIES,
      cannotTurnOff: CANNOT_TURN_OFF,
      spaces: theirs.map((space) => ({
        space: space as SpacePreferences['space'],
        modes: Object.fromEntries(
          categoriesFor(space.kind as SpacePreferences['space']['kind']).map((c) => [c, chosen.find((p) => p.subjectSpaceId === space.id && p.category === c)?.mode ?? 'instant']),
        ),
      })),
    };
  }

  async setPreference(userId: string, input: { spaceId: string; category: NotificationCategory; mode: DeliveryMode }): Promise<SpacePreferences> {
    const [space] = await this.db
      .select({ id: spaces.id, kind: spaces.kind, name: spaces.name })
      .from(memberships)
      .innerJoin(spaces, eq(spaces.id, memberships.spaceId))
      .where(and(eq(memberships.userId, userId), eq(memberships.spaceId, input.spaceId), eq(memberships.status, 'active')));
    if (!space) throw new AppError(HttpStatus.NOT_FOUND, 'space_not_found', 'No such space.');
    if (!categoriesFor(space.kind as SpacePreferences['space']['kind']).includes(input.category)) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'category_not_applicable', 'This space has no such notices.');
    }
    if (input.mode === 'off' && CANNOT_TURN_OFF.includes(input.category)) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'notification_required', 'These notices can go into the digest, but not be turned off.');
    }
    await this.db
      .insert(notificationPreferences)
      .values({ userId, subjectSpaceId: input.spaceId, category: input.category, mode: input.mode, updatedAt: this.clock.now() })
      .onConflictDoUpdate({
        target: [notificationPreferences.userId, notificationPreferences.subjectSpaceId, notificationPreferences.category],
        set: { mode: input.mode, updatedAt: this.clock.now() },
      });
    return (await this.preferences(userId)).spaces.find((s) => s.space.id === input.spaceId)!;
  }

  // --- US-084 the weekly digest -----------------------------------------------------------------

  /**
   * FR-171: each Monday (or the first run after it), everything held before that Monday goes out as
   * one digest per person — one notice in the centre, and one email when they take emails. Keyed by
   * the week, so a rerun sends nothing twice (FR-172).
   */
  async runDigests(): Promise<number> {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(this.clock.now());
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const back = (weekday - DIGEST_WEEKDAY + 7) % 7;
    const weekOf = new Date(Date.parse(`${today}T00:00:00Z`) - back * 86_400_000).toISOString().slice(0, 10);
    const cutoff = new Date(Date.parse(`${weekOf}T00:00:00Z`) + UTC_OFFSET_HOURS * 3_600_000);

    const held = and(eq(notifications.delivery, 'digest'), isNull(notifications.digestId), lt(notifications.createdAt, cutoff));
    const people = await this.db.selectDistinct({ userId: notifications.userId }).from(notifications).where(held);
    let sent = 0;
    for (const { userId } of people) {
      const [user] = await this.db.select().from(users).where(eq(users.id, userId));
      if (!user || user.deletedAt) continue;
      const items = await this.db
        .select({ id: notifications.id, kind: notifications.kind, space: { id: spaces.id, kind: spaces.kind, name: spaces.name } })
        .from(notifications)
        .leftJoin(spaces, eq(spaces.id, notifications.subjectSpaceId))
        .where(and(eq(notifications.userId, userId), held, this.stillTheirs(userId)))
        .orderBy(asc(notifications.createdAt));
      const eventKey = `digest:${weekOf}`;
      const [fresh] = await this.db
        .insert(notifications)
        .values({
          userId,
          subjectSpaceId: null,
          eventKey,
          kind: 'digest',
          href: `/avisos?resumen=${weekOf}`,
          details: { weekOf, count: String(items.length), spaces: String(new Set(items.map((i) => i.space?.id)).size) },
          createdAt: this.clock.now(),
          delivery: 'instant',
        })
        .onConflictDoNothing()
        .returning({ id: notifications.id });
      const digestId = fresh?.id ?? (await this.db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.eventKey, eventKey))))[0]!.id;
      // Everything held up to now is carried — including what was about a space since left, which is simply not counted.
      await this.db.update(notifications).set({ digestId }).where(and(eq(notifications.userId, userId), held));
      if (!fresh || items.length === 0) continue;
      sent++;
      if (!user.dueReminders || !user.emailVerifiedAt) continue;
      const locale = user.locale as Locale;
      const words = SPACE_WORDS[locale];
      const groups = new Map<string, { spaceLabel: string; counts: Partial<Record<NotificationCategory, number>> }>();
      for (const i of items) {
        const key = i.space?.id ?? '';
        const label = !i.space?.id ? '' : i.space.kind === 'personal' ? words.personal : `${words[i.space.kind as 'household' | 'business']} · ${i.space.name ?? ''}`;
        const g = groups.get(key) ?? { spaceLabel: label, counts: {} };
        const c = CATEGORY_OF[i.kind as Exclude<NotificationKind, 'digest'>];
        g.counts[c] = (g.counts[c] ?? 0) + 1;
        groups.set(key, g);
      }
      await this.mail.enqueue({
        kind: 'notifications-digest',
        to: user.email,
        locale,
        weekOf,
        groups: [...groups.values()],
        url: new URL(`/avisos?resumen=${weekOf}`, this.env.WEB_URL).toString(),
        preferencesUrl: new URL('/ajustes#avisos', this.env.WEB_URL).toString(),
      });
    }
    return sent;
  }

  /** A notice about a space the person has left is no longer theirs to see. */
  private stillTheirs(userId: string) {
    return sql`(${notifications.subjectSpaceId} is null or exists (select 1 from ${memberships} m where m.space_id = ${notifications.subjectSpaceId} and m.user_id = ${userId} and m.status = 'active'))`;
  }
}
