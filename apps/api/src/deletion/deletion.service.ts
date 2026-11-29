import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { type Locale, RETAINED_AFTER_DELETION, RETENTION_YEARS, type RetainedItem } from '@ufe/shared';
import { and, eq, gt, sql } from 'drizzle-orm';
import { verifyPassword } from '../auth/credentials';
import { RateLimitService } from '../auth/rate-limit.service';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { ENV, Env } from '../config/env';
import { Database, DB } from '../db/database';
import { RequestDb } from '../db/request-db';
import { accountDeletions, AccountDeletionStatus, deletionOffers, User, users } from '../db/schema';
import { MailQueue } from '../mail/mail-queue';
import { InvitationsService } from '../spaces/invitations.service';
import { SpacesService } from '../spaces/spaces.service';

/** FR-138: an export offered more than this long ago no longer counts as offered. */
const OFFER_TTL_MS = 60 * 60_000;
/** Wrong passwords allowed while confirming a deletion, per person, in the window below. */
const MAX_PASSWORD_FAILURES = 5;
const PASSWORD_WINDOW_MS = 15 * 60_000;

type Kind = 'personal' | 'household' | 'business';

export interface SpaceToDelete {
  id: string;
  kind: Kind;
  name: string | null;
  entries: number;
  documents: number;
  /** Other people still in the space: while there are any, it cannot be deleted. */
  otherMembers: number;
}

export interface DeletionState {
  status: AccountDeletionStatus;
  requestedAt: string;
  scheduledFor: string;
  blockedReason: string | null;
}

export interface AccountDeletionPreview {
  /** FR-138: this preview is the export being offered; a deletion must name it. */
  offerId: string;
  exportPath: string;
  state: DeletionState | null;
  delayDays: number;
  /** Spaces you own: removed, with everything in them. */
  deletes: SpaceToDelete[];
  /** Spaces you belong to but do not own: you leave them; what you recorded stays, attributed to a former member. */
  leaves: { id: string; kind: Kind; name: string | null }[];
  /** Owned spaces where others still are: the deletion cannot be asked for until they are not. */
  blockers: SpaceToDelete[];
  retained: RetainedItem[];
  retentionYears: number;
}

export interface SpaceDeletionPreview {
  offerId: string;
  exportPath: string;
  space: SpaceToDelete;
  /** Why it cannot be deleted now, if it cannot. */
  refusal: 'personal_space_not_deletable' | 'space_has_members' | null;
}

/**
 * US-068 / FR-137, FR-138, AC-12.4, AC-01.5: deleting is a decision, not a mystery. A space goes at
 * once, with the password, once its export was offered. An account goes in two steps: asked for with
 * the password, then carried out after a delay unless cancelled — its spaces removed, its sign-in
 * emptied, and a note of exactly what remains and for how long.
 */
@Injectable()
export class DeletionService {
  private readonly logger = new Logger('Deletion');

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly invitations: InvitationsService,
    private readonly limits: RateLimitService,
    private readonly mail: MailQueue,
    private readonly requestDb: RequestDb,
  ) {}

  // ---- Account ---------------------------------------------------------------------------------

  async previewAccount(user: User): Promise<AccountDeletionPreview> {
    const offerId = await this.offer(user.id, null);
    const { owned, member } = await this.spacesOf(user.id);
    return {
      offerId,
      exportPath: '/exportar',
      state: await this.state(user.id),
      delayDays: this.env.DELETION_DELAY_DAYS,
      deletes: owned,
      leaves: member,
      blockers: owned.filter((s) => s.otherMembers > 0),
      retained: [...RETAINED_AFTER_DELETION],
      retentionYears: RETENTION_YEARS,
    };
  }

  /** Step one: the password, the export offered, nobody else in a space you own. */
  async requestAccount(user: User, input: { password: string; offerId: string }): Promise<DeletionState> {
    await this.confirmPassword(user, input.password);
    await this.requireOffer(user.id, input.offerId, null);
    if (await this.state(user.id).then((s) => s?.status === 'scheduled')) {
      throw new AppError(HttpStatus.CONFLICT, 'deletion_already_scheduled', 'Your account is already set to be deleted.');
    }
    const blockers = (await this.spacesOf(user.id)).owned.filter((s) => s.otherMembers > 0);
    if (blockers.length) {
      throw new AppError(HttpStatus.CONFLICT, 'owned_space_has_members', 'Spaces you own still have other members.', { spaces: blockers.map((s) => ({ id: s.id, name: s.name })) });
    }
    const now = this.clock.now();
    const scheduledFor = new Date(now.getTime() + this.env.DELETION_DELAY_DAYS * 86_400_000);
    // A blocked request from before is replaced by this one.
    await this.db.update(accountDeletions).set({ status: 'cancelled', cancelledAt: now }).where(and(eq(accountDeletions.userId, user.id), eq(accountDeletions.status, 'blocked')));
    await this.db.insert(accountDeletions).values({ userId: user.id, status: 'scheduled', requestedAt: now, scheduledFor });
    await this.mail.enqueue({
      kind: 'account-deletion-scheduled',
      to: user.email,
      locale: user.locale as Locale,
      scheduledFor: scheduledFor.toISOString(),
      cancelUrl: new URL('/cuenta/eliminar', this.env.WEB_URL).toString(),
    });
    return (await this.state(user.id))!;
  }

  async cancelAccount(user: User): Promise<void> {
    const [open] = await this.db
      .update(accountDeletions)
      .set({ status: 'cancelled', cancelledAt: this.clock.now() })
      .where(and(eq(accountDeletions.userId, user.id), sql`${accountDeletions.status} in ('scheduled', 'blocked')`))
      .returning({ id: accountDeletions.id });
    if (!open) throw new AppError(HttpStatus.NOT_FOUND, 'no_deletion_scheduled', 'There is no deletion to cancel.');
  }

  /** Step two, from the daily run: every deletion whose delay has passed; then what was kept long enough. */
  async runDue(): Promise<{ completed: number; blocked: number; expired: number }> {
    const due = await this.db
      .select({ id: accountDeletions.id, userId: accountDeletions.userId })
      .from(accountDeletions)
      .where(and(eq(accountDeletions.status, 'scheduled'), sql`${accountDeletions.scheduledFor} <= ${this.clock.now()}`));
    let completed = 0;
    let blocked = 0;
    for (const d of due) {
      const outcome = await this.requestDb.asUser(d.userId, () => this.carryOut(d.id, d.userId));
      if (outcome === 'completed') completed++;
      else blocked++;
    }
    const before = new Date(this.clock.now());
    before.setUTCFullYear(before.getUTCFullYear() - RETENTION_YEARS);
    const expired = Number(((await this.db.execute(sql`select ufe_expire_retained(${before}) as n`)).rows[0] as { n: string | number }).n);
    return { completed, blocked, expired };
  }

  private async carryOut(deletionId: string, userId: string): Promise<'completed' | 'blocked'> {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId));
    if (!user) return 'blocked';
    const { owned, member } = await this.spacesOf(userId);
    // Someone joined a space you own while you waited: it is theirs too now, so nothing is removed.
    const blockers = owned.filter((s) => s.otherMembers > 0);
    if (blockers.length) {
      await this.db.update(accountDeletions).set({ status: 'blocked', blockedReason: 'owned_space_has_members' }).where(eq(accountDeletions.id, deletionId));
      return 'blocked';
    }
    // FR-010: leaving keeps what you recorded where it is, attributed to you as a former member.
    for (const s of member) await this.invitations.leave(user, s.id);
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      for (const s of owned) await tx.execute(sql`select ufe_purge_space(${s.id}::uuid)`);
      await tx.execute(sql`delete from sessions where user_id = ${userId}`);
      await tx.execute(sql`delete from email_verification_tokens where user_id = ${userId}`);
      await tx.execute(sql`delete from password_reset_tokens where user_id = ${userId}`);
      await tx.execute(sql`delete from deletion_offers where user_id = ${userId}`);
      // US-080: what was measured about this person goes with them.
      await tx.execute(sql`delete from commercial_events where user_id = ${userId}`);
      await tx.execute(sql`delete from notifications where user_id = ${userId}`);
      await tx.execute(sql`delete from notification_preferences where user_id = ${userId}`);
      // What they told the team goes with them.
      await tx.execute(sql`delete from feedback where user_id = ${userId}`);
      await tx.execute(sql`delete from auth_attempts where key in (${user.email}, ${userId})`);
      // An invitation names the person by email; once they are gone, it does not.
      const gone = `deleted-${userId}@deleted.ufe.invalid`;
      await tx.execute(sql`update invitations set email = ${gone} where email = ${user.email}`);
      // The row stays — other books still name this id as who acted — but it holds nothing personal.
      await tx.execute(sql`update users set email = ${gone}, password_hash = '!', email_verified_at = null, due_reminders = false, deleted_at = ${now}, updated_at = ${now} where id = ${userId}`);
      await tx
        .update(accountDeletions)
        .set({ status: 'completed', completedAt: now, spaces: owned.map((s) => ({ id: s.id, kind: s.kind })) })
        .where(eq(accountDeletions.id, deletionId));
    });
    await this.mail.enqueue({
      kind: 'account-deleted',
      to: user.email,
      locale: user.locale as Locale,
      deletedAt: now.toISOString(),
      retained: [...RETAINED_AFTER_DELETION],
      retentionYears: RETENTION_YEARS,
    });
    this.logger.log(`account ${userId} deleted with ${owned.length} spaces`);
    return 'completed';
  }

  // ---- One space -------------------------------------------------------------------------------

  async previewSpace(user: User, spaceId: string): Promise<SpaceDeletionPreview> {
    const view = await this.spaces.requirePermission(user.id, spaceId, 'space.delete');
    const offerId = await this.offer(user.id, spaceId);
    const space = await this.describe(user.id, { id: view.id, kind: view.kind, name: view.name });
    return { offerId, exportPath: '/exportar', space, refusal: this.refusal(space) };
  }

  /** FR-138: the password, and the export offered for this space; never a personal space (AC-01.5). */
  async deleteSpace(user: User, spaceId: string, input: { password: string; offerId: string }): Promise<void> {
    const view = await this.spaces.requirePermission(user.id, spaceId, 'space.delete');
    const space = await this.describe(user.id, { id: view.id, kind: view.kind, name: view.name });
    const refusal = this.refusal(space);
    if (refusal === 'personal_space_not_deletable') {
      throw new AppError(HttpStatus.CONFLICT, refusal, 'Your personal space is deleted only with your account. Take your data with you first.', {
        hasEntries: space.entries > 0,
        exportPath: '/exportar',
        accountDeletionPath: '/cuenta/eliminar',
      });
    }
    if (refusal === 'space_has_members') {
      throw new AppError(HttpStatus.CONFLICT, refusal, 'Other people are still in this space.', { otherMembers: space.otherMembers });
    }
    await this.confirmPassword(user, input.password);
    await this.requireOffer(user.id, input.offerId, spaceId);
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select ufe_purge_space(${spaceId}::uuid)`);
    });
    this.logger.log(`space ${spaceId} deleted by ${user.id}`);
  }

  private refusal(space: SpaceToDelete): SpaceDeletionPreview['refusal'] {
    if (space.kind === 'personal') return 'personal_space_not_deletable';
    if (space.otherMembers > 0) return 'space_has_members';
    return null;
  }

  // ---- Shared ----------------------------------------------------------------------------------

  /** Whether a deletion is on its way, without offering anything — for a banner on every page. */
  async state(userId: string): Promise<DeletionState | null> {
    const [row] = await this.db
      .select()
      .from(accountDeletions)
      .where(and(eq(accountDeletions.userId, userId), sql`${accountDeletions.status} in ('scheduled', 'blocked')`));
    return row ? { status: row.status, requestedAt: row.requestedAt.toISOString(), scheduledFor: row.scheduledFor.toISOString(), blockedReason: row.blockedReason } : null;
  }

  private async offer(userId: string, spaceId: string | null): Promise<string> {
    const [row] = await this.db.insert(deletionOffers).values({ userId, targetSpaceId: spaceId, createdAt: this.clock.now() }).returning({ id: deletionOffers.id });
    return row!.id;
  }

  private async requireOffer(userId: string, offerId: string, spaceId: string | null): Promise<void> {
    const since = new Date(this.clock.now().getTime() - OFFER_TTL_MS);
    const [row] = await this.db
      .select({ id: deletionOffers.id })
      .from(deletionOffers)
      .where(
        and(
          eq(deletionOffers.id, offerId),
          eq(deletionOffers.userId, userId),
          spaceId ? eq(deletionOffers.targetSpaceId, spaceId) : sql`${deletionOffers.targetSpaceId} is null`,
          gt(deletionOffers.createdAt, since),
        ),
      );
    if (!row) throw new AppError(HttpStatus.CONFLICT, 'export_not_offered', 'Open the deletion page again: your data must be offered for download first.', { exportPath: '/exportar' });
  }

  private async confirmPassword(user: User, password: string): Promise<void> {
    await this.limits.assertUnder([{ kind: 'password_confirm', key: user.id, max: MAX_PASSWORD_FAILURES, windowMs: PASSWORD_WINDOW_MS }]);
    if (!(await verifyPassword(user.passwordHash, password))) {
      await this.limits.record([{ kind: 'password_confirm', key: user.id }]);
      throw new AppError(HttpStatus.FORBIDDEN, 'wrong_password', 'That is not your password.');
    }
    await this.limits.clear('password_confirm', user.id);
  }

  private async spacesOf(userId: string): Promise<{ owned: SpaceToDelete[]; member: { id: string; kind: Kind; name: string | null }[] }> {
    const rows = (
      await this.db.execute(sql`
        select s.id, s.kind, s.name, m.role from memberships m join spaces s on s.id = m.space_id
         where m.user_id = ${userId} and m.status = 'active'
         order by case when s.kind = 'personal' then 0 else 1 end, m.created_at
      `)
    ).rows as { id: string; kind: Kind; name: string | null; role: string }[];
    const owned: SpaceToDelete[] = [];
    for (const r of rows.filter((x) => x.role === 'owner')) owned.push(await this.describe(userId, r));
    return { owned, member: rows.filter((x) => x.role !== 'owner').map(({ id, kind, name }) => ({ id, kind, name })) };
  }

  private async describe(userId: string, s: { id: string; kind: Kind; name: string | null }): Promise<SpaceToDelete> {
    const counts = (
      await this.db.execute(sql`
        select (select count(*) from journal_entries where space_id = ${s.id})::int as entries,
               (select count(*) from documents where space_id = ${s.id})::int as documents,
               (select count(*) from memberships where space_id = ${s.id} and status = 'active' and user_id <> ${userId})::int as others
      `)
    ).rows[0] as { entries: number; documents: number; others: number };
    return { ...s, entries: counts.entries, documents: counts.documents, otherMembers: counts.others };
  }
}
