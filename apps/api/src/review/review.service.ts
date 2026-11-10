import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { can } from '../authz/permissions';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import { accounts, attachments, closePreparations, journalEntries, memberships, periodCloses, reviewComments, reviewItems, spaces, User, users } from '../db/schema';
import { NotificationsService } from '../notifications/notifications.service';
import { CloseService } from '../periods/close.service';
import { SpacesService, SpaceView } from '../spaces/spaces.service';

type Kind = 'flag' | 'document_request';
type TargetKind = 'month' | 'account' | 'entry';

export interface ReviewItemView {
  id: string;
  kind: Kind;
  target: { kind: TargetKind; id: string | null; month: string | null; label: string };
  note: string;
  raisedBy: { id: string; email: string };
  state: 'open' | 'answered' | 'withdrawn';
  answer: string | null;
  attachmentId: string | null;
  settledBy: { id: string; email: string } | null;
  settledAt: string | null;
  createdAt: string;
  comments: { id: string; author: { id: string; email: string }; body: string; createdAt: string }[];
  /** What the reader may do with it here; the API checks again. */
  can: { comment: boolean; answer: boolean; withdraw: boolean };
}

export interface PreparationView {
  id: string;
  month: string;
  preparedBy: { id: string; email: string };
  note: string | null;
  canClose: boolean;
  blockers: { kind: string }[];
  createdAt: string;
  /** Whether someone who may close has closed the month since — the preparation itself closes nothing. */
  closed: boolean;
}

export interface ClientView {
  spaceId: string;
  name: string | null;
  seatExpiresAt: string;
  /** What this professional raised there and is still open — counted per client, never across them. */
  openFlags: number;
  openRequests: number;
  /** Answered since the professional last looked is not tracked; this is what was answered at all. */
  answered: number;
  lastClosedMonth: string | null;
  latestPreparation: { month: string; closed: boolean } | null;
}

export interface RaiseInput {
  kind: Kind;
  targetKind: TargetKind;
  targetId?: string;
  month?: string;
  note: string;
}

/**
 * E31 / US-131 / FR-307, FR-308: review that stays review. A reviewer flags a month, an account or an
 * entry, asks for a document, comments, and prepares a month's close — and none of it posts, approves
 * or closes. Whoever keeps the books answers; only someone who may close does. A professional's list of
 * clients keeps each business apart: counts per client, no figures, nothing summed across them.
 */
@Injectable()
export class ReviewService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
    private readonly closes: CloseService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(userId: string, spaceId: string): Promise<ReviewItemView[]> {
    const space = await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(reviewItems).where(eq(reviewItems.spaceId, spaceId)).orderBy(sql`case when ${reviewItems.state} = 'open' then 0 else 1 end`, desc(reviewItems.createdAt));
    return this.views(space, userId, rows);
  }

  async raise(actor: User, spaceId: string, input: RaiseInput): Promise<ReviewItemView> {
    const space = await this.business(actor.id, spaceId, 'review.raise');
    const target = await this.target(actor.id, spaceId, input);
    const [row] = await this.db
      .insert(reviewItems)
      .values({ spaceId, kind: input.kind, targetKind: input.targetKind, targetId: target.id, month: target.month, note: input.note.trim(), raisedByUserId: actor.id, createdAt: this.clock.now() })
      .returning();
    await this.tellOwner(space, actor, `review:${row!.id}`, { what: input.kind, label: target.label });
    return (await this.views(space, actor.id, [row!]))[0]!;
  }

  async comment(actor: User, spaceId: string, itemId: string, body: string): Promise<ReviewItemView> {
    const space = await this.business(actor.id, spaceId, 'review.raise');
    const item = await this.item(spaceId, itemId);
    if (item.state !== 'open') throw new AppError(HttpStatus.CONFLICT, 'review_settled', 'This has been answered or withdrawn; raise it again if it still stands.');
    await this.db.insert(reviewComments).values({ spaceId, itemId, authorUserId: actor.id, body: body.trim(), createdAt: this.clock.now() });
    return (await this.views(space, actor.id, [item]))[0]!;
  }

  /** Whoever keeps the books answers; a document request may be answered with the attachment asked for. */
  async answer(actor: User, spaceId: string, itemId: string, input: { answer: string; attachmentId?: string }): Promise<ReviewItemView> {
    const space = await this.business(actor.id, spaceId, 'review.answer');
    const item = await this.item(spaceId, itemId);
    if (item.state !== 'open') throw new AppError(HttpStatus.CONFLICT, 'review_settled', 'This has already been answered or withdrawn.');
    if (input.attachmentId) {
      if (item.kind !== 'document_request') throw new AppError(HttpStatus.BAD_REQUEST, 'attachment_not_requested', 'Only a document request is answered with a document.');
      const [found] = await this.db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.id, input.attachmentId), eq(attachments.spaceId, spaceId)));
      if (!found) throw new AppError(HttpStatus.NOT_FOUND, 'attachment_not_found', 'No such document in this space.');
    }
    const [row] = await this.db
      .update(reviewItems)
      .set({ state: 'answered', answer: input.answer.trim(), attachmentId: input.attachmentId ?? null, settledByUserId: actor.id, settledAt: this.clock.now() })
      .where(and(eq(reviewItems.id, itemId), eq(reviewItems.state, 'open')))
      .returning();
    if (!row) throw new AppError(HttpStatus.CONFLICT, 'review_settled', 'This has already been answered or withdrawn.');
    return (await this.views(space, actor.id, [row]))[0]!;
  }

  /** Only the person who raised it takes it back. */
  async withdraw(actor: User, spaceId: string, itemId: string): Promise<ReviewItemView> {
    const space = await this.business(actor.id, spaceId, 'review.raise');
    const item = await this.item(spaceId, itemId);
    if (item.raisedByUserId !== actor.id) throw new AppError(HttpStatus.FORBIDDEN, 'not_raiser', 'Only whoever raised it can withdraw it.');
    const [row] = await this.db
      .update(reviewItems)
      .set({ state: 'withdrawn', settledByUserId: actor.id, settledAt: this.clock.now() })
      .where(and(eq(reviewItems.id, itemId), eq(reviewItems.state, 'open')))
      .returning();
    if (!row) throw new AppError(HttpStatus.CONFLICT, 'review_settled', 'This has already been answered or withdrawn.');
    return (await this.views(space, actor.id, [row]))[0]!;
  }

  /**
   * FR-307: a month's close prepared — the checklist taken as it stands, with a note. It locks nothing;
   * the owner (or an administrator) closes through the close itself, which checks again.
   */
  async prepare(actor: User, spaceId: string, month: string, note: string | null): Promise<PreparationView> {
    const space = await this.business(actor.id, spaceId, 'period.prepare');
    const list = await this.closes.checklist(actor.id, spaceId, month);
    if (list.close) throw new AppError(HttpStatus.CONFLICT, 'month_already_closed', 'That month is already closed.');
    const blockers = [...list.sequence, ...list.checks.flatMap((c) => c.blockers)].map((b) => ({ kind: b.kind }));
    const [row] = await this.db
      .insert(closePreparations)
      .values({ spaceId, month: list.month, preparedByUserId: actor.id, note: note?.trim() || null, canClose: list.canClose, blockers, createdAt: this.clock.now() })
      .returning();
    await this.tellOwner(space, actor, `prepared:${row!.id}`, { what: 'close', label: list.month });
    return (await this.preparationViews(spaceId, [row!]))[0]!;
  }

  async preparations(userId: string, spaceId: string): Promise<PreparationView[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(closePreparations).where(eq(closePreparations.spaceId, spaceId)).orderBy(desc(closePreparations.createdAt)).limit(24);
    return this.preparationViews(spaceId, rows);
  }

  /**
   * FR-308: the businesses a professional holds a seat in, each on its own — what they raised there and
   * where its closes stand. No balances, no totals, nothing from one client set beside another's books.
   */
  async clients(userId: string): Promise<ClientView[]> {
    const now = this.clock.now();
    const seats = await this.db
      .select({ spaceId: spaces.id, name: spaces.name, seatExpiresAt: memberships.seatExpiresAt })
      .from(memberships)
      .innerJoin(spaces, eq(spaces.id, memberships.spaceId))
      .where(and(eq(memberships.userId, userId), eq(memberships.status, 'active'), eq(memberships.role, 'professional'), gt(memberships.seatExpiresAt, now)))
      .orderBy(asc(spaces.name));
    const out: ClientView[] = [];
    for (const s of seats) {
      const counts = (
        await this.db.execute(sql`
          select count(*) filter (where kind = 'flag' and state = 'open')::int as flags,
                 count(*) filter (where kind = 'document_request' and state = 'open')::int as requests,
                 count(*) filter (where state = 'answered')::int as answered
            from review_items where space_id = ${s.spaceId} and raised_by_user_id = ${userId}
        `)
      ).rows[0] as { flags: number; requests: number; answered: number };
      const [closed] = await this.db
        .select({ month: periodCloses.month })
        .from(periodCloses)
        .where(and(eq(periodCloses.spaceId, s.spaceId), isNull(periodCloses.reopenedAt)))
        .orderBy(desc(periodCloses.month))
        .limit(1);
      const [prep] = await this.preparationViews(s.spaceId, await this.db.select().from(closePreparations).where(eq(closePreparations.spaceId, s.spaceId)).orderBy(desc(closePreparations.createdAt)).limit(1));
      out.push({
        spaceId: s.spaceId,
        name: s.name,
        seatExpiresAt: s.seatExpiresAt!.toISOString(),
        openFlags: counts.flags,
        openRequests: counts.requests,
        answered: counts.answered,
        lastClosedMonth: closed?.month ?? null,
        latestPreparation: prep ? { month: prep.month, closed: prep.closed } : null,
      });
    }
    return out;
  }

  private async business(userId: string, spaceId: string, action: Parameters<SpacesService['requirePermission']>[2]): Promise<SpaceView> {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'business_space_only', 'Review is kept in a business space.');
    return space;
  }

  private async item(spaceId: string, itemId: string) {
    const [row] = await this.db.select().from(reviewItems).where(and(eq(reviewItems.id, itemId), eq(reviewItems.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'review_not_found', 'Nothing raised with this id here.');
    return row;
  }

  /** What it is about must exist in this business; a private account named from elsewhere is refused and recorded (FR-310). */
  private async target(userId: string, spaceId: string, input: RaiseInput): Promise<{ id: string | null; month: string | null; label: string }> {
    if (input.targetKind === 'month') {
      if (!input.month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month) || input.targetId) throw new AppError(HttpStatus.BAD_REQUEST, 'target_invalid', 'A month is written YYYY-MM.');
      return { id: null, month: input.month, label: input.month };
    }
    if (!input.targetId || input.month) throw new AppError(HttpStatus.BAD_REQUEST, 'target_invalid', 'Say which account or entry it is about.');
    if (input.targetKind === 'account') {
      const [a] = await this.db.select({ id: accounts.id, name: accounts.name, code: accounts.code }).from(accounts).where(and(eq(accounts.id, input.targetId), eq(accounts.spaceId, spaceId)));
      if (!a) return this.privacy.accountNotFound(userId, spaceId, input.targetId, 'review');
      return { id: a.id, month: null, label: a.name ?? a.code };
    }
    const [e] = await this.db.select({ id: journalEntries.id, description: journalEntries.description }).from(journalEntries).where(and(eq(journalEntries.id, input.targetId), eq(journalEntries.spaceId, spaceId)));
    if (!e) return this.privacy.entryNotFound(userId, spaceId, input.targetId, 'review');
    return { id: e.id, month: null, label: e.description };
  }

  private async tellOwner(space: SpaceView, actor: User, eventKey: string, details: { what: string; label: string }): Promise<void> {
    const [owner] = await this.db.select({ id: spaces.ownerUserId }).from(spaces).where(eq(spaces.id, space.id));
    if (!owner || owner.id === actor.id) return;
    await this.notifications.notify({ userId: owner.id, eventKey, kind: 'review_raised', spaceId: space.id, href: '/revision', details: { email: actor.email, space: space.name ?? '', ...details } });
  }

  private async views(space: SpaceView, userId: string, rows: (typeof reviewItems.$inferSelect)[]): Promise<ReviewItemView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const comments = await this.db.select().from(reviewComments).where(inArray(reviewComments.itemId, ids)).orderBy(asc(reviewComments.createdAt));
    const people = [...new Set([...rows.flatMap((r) => [r.raisedByUserId, r.settledByUserId ?? r.raisedByUserId]), ...comments.map((c) => c.authorUserId)])];
    const emails = new Map((await this.db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, people))).map((u) => [u.id, u.email]));
    const who = (id: string) => ({ id, email: emails.get(id) ?? '' });
    const accountIds = rows.filter((r) => r.targetKind === 'account').map((r) => r.targetId!);
    const entryIds = rows.filter((r) => r.targetKind === 'entry').map((r) => r.targetId!);
    const accountLabels = new Map(
      accountIds.length ? (await this.db.select({ id: accounts.id, name: accounts.name, code: accounts.code, templateKey: accounts.templateKey }).from(accounts).where(inArray(accounts.id, accountIds))).map((a) => [a.id, a.name ?? a.templateKey ?? a.code]) : [],
    );
    const entryLabels = new Map(entryIds.length ? (await this.db.select({ id: journalEntries.id, d: journalEntries.description }).from(journalEntries).where(inArray(journalEntries.id, entryIds))).map((e) => [e.id, e.d]) : []);
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      target: { kind: r.targetKind, id: r.targetId, month: r.month, label: r.targetKind === 'month' ? r.month! : r.targetKind === 'account' ? (accountLabels.get(r.targetId!) ?? '') : (entryLabels.get(r.targetId!) ?? '') },
      note: r.note,
      raisedBy: who(r.raisedByUserId),
      state: r.state,
      answer: r.answer,
      attachmentId: r.attachmentId,
      settledBy: r.settledByUserId ? who(r.settledByUserId) : null,
      settledAt: r.settledAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      comments: comments.filter((c) => c.itemId === r.id).map((c) => ({ id: c.id, author: who(c.authorUserId), body: c.body, createdAt: c.createdAt.toISOString() })),
      can: {
        comment: r.state === 'open' && can(space.role, 'review.raise'),
        answer: r.state === 'open' && can(space.role, 'review.answer'),
        withdraw: r.state === 'open' && r.raisedByUserId === userId,
      },
    }));
  }

  private async preparationViews(spaceId: string, rows: (typeof closePreparations.$inferSelect)[]): Promise<PreparationView[]> {
    if (rows.length === 0) return [];
    const emails = new Map((await this.db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, [...new Set(rows.map((r) => r.preparedByUserId))]))).map((u) => [u.id, u.email]));
    const closed = new Set(
      (
        await this.db
          .select({ month: periodCloses.month })
          .from(periodCloses)
          .where(and(eq(periodCloses.spaceId, spaceId), isNull(periodCloses.reopenedAt), inArray(periodCloses.month, rows.map((r) => r.month))))
      ).map((c) => c.month),
    );
    return rows.map((r) => ({
      id: r.id,
      month: r.month,
      preparedBy: { id: r.preparedByUserId, email: emails.get(r.preparedByUserId) ?? '' },
      note: r.note,
      canClose: r.canClose,
      blockers: r.blockers,
      createdAt: r.createdAt.toISOString(),
      closed: closed.has(r.month),
    }));
  }
}
