import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { ENV, Env } from '../config/env';
import { Database, DB } from '../db/database';
import { Session, sessions, User, users } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { generateToken, hashToken } from './credentials';

export const SESSION_COOKIE = 'ufe_session';

export type RevokeReason = 'sign_out' | 'sign_out_everywhere' | 'password_reset' | 'rotated';

type Executor = Pick<Database, 'insert' | 'update' | 'select'>;

export interface ActiveSession {
  session: Session;
  user: User;
  /** FR-006: the space this session is working in; the personal space unless switched. */
  activeSpaceId: string | null;
}

@Injectable()
export class SessionService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  get ttlMs(): number {
    return this.env.SESSION_TTL_DAYS * 86_400_000;
  }

  /** Returns the raw token for the cookie; only its hash is stored. */
  async create(
    userId: string,
    meta: { ip?: string; userAgent?: string; activeSpaceId?: string | null },
    db: Executor = this.db,
  ): Promise<{ token: string; expiresAt: Date }> {
    const now = this.clock.now();
    const token = generateToken();
    const expiresAt = new Date(now.getTime() + this.ttlMs);
    await db.insert(sessions).values({
      userId,
      tokenHash: hashToken(token),
      createdAt: now,
      expiresAt,
      activeSpaceId: meta.activeSpaceId ?? null,
      ip: meta.ip ?? null,
      userAgent: meta.userAgent?.slice(0, 500) ?? null,
    });
    return { token, expiresAt };
  }

  /** A session counts only if it is unrevoked, unexpired and its owner is verified. */
  async resolve(token: string | undefined): Promise<ActiveSession | null> {
    if (!token) return null;
    const [row] = await this.db
      .select({ session: sessions, user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.tokenHash, hashToken(token)),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, this.clock.now()),
        ),
      );
    if (!row || !row.user.emailVerifiedAt) return null;
    // FR-010: losing a membership ends access on the next request, so a stale active space
    // falls back to the personal one rather than lingering.
    const stored = row.session.activeSpaceId;
    const activeSpaceId =
      stored && (await this.spaces.isActiveMember(row.user.id, stored))
        ? stored
        : await this.spaces.personalSpaceId(row.user.id);
    return { ...row, activeSpaceId };
  }

  /** FR-006: changes this session's space only. The caller has already checked membership. */
  async setActiveSpace(sessionId: string, spaceId: string): Promise<void> {
    await this.db.update(sessions).set({ activeSpaceId: spaceId }).where(eq(sessions.id, sessionId));
  }

  async revoke(sessionId: string, reason: RevokeReason, db: Executor = this.db): Promise<void> {
    await db
      .update(sessions)
      .set({ revokedAt: this.clock.now(), revokedReason: reason })
      .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
  }

  /** Revoking by token covers a cookie presented at sign-in, whoever it belonged to. */
  async revokeByToken(token: string, reason: RevokeReason): Promise<void> {
    await this.db
      .update(sessions)
      .set({ revokedAt: this.clock.now(), revokedReason: reason })
      .where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt)));
  }

  /** FR-002 sign-out-everywhere; also used whenever the account's credentials change. */
  /** Every other session of this person — the one asking stays signed in. */
  async revokeOthers(userId: string, keepSessionId: string, reason: RevokeReason, db: Executor = this.db): Promise<void> {
    await db
      .update(sessions)
      .set({ revokedAt: this.clock.now(), revokedReason: reason })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), ne(sessions.id, keepSessionId)));
  }

  async revokeAllForUser(userId: string, reason: RevokeReason, db: Executor = this.db): Promise<void> {
    await db
      .update(sessions)
      .set({ revokedAt: this.clock.now(), revokedReason: reason })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  }
}
