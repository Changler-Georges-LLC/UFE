import { timingSafeEqual } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DueItem, ExpiringItem, Locale } from '@ufe/shared';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Env, ENV } from '../config/env';
import { Database, DB } from '../db/database';
import { RequestDb } from '../db/request-db';
import { dueReminders, memberships, spaces, User, users } from '../db/schema';
import { AttachmentsService } from '../documents/attachments.service';
import { addDays } from '../income/schedule';
import { MailQueue } from '../mail/mail-queue';
import { InsuranceService } from '../insurance/insurance.service';
import { NotificationsService } from '../notifications/notifications.service';
import { agreementsDue } from '../obligations/informal.service';
import { instancesBetween } from '../obligations/instances';

/** How a space is named in an email, in the reader's language. */
const SPACE_WORDS: Record<Locale, { personal: string; household: string; business: string }> = {
  es: { personal: 'Personal', household: 'Hogar', business: 'Negocio' },
  en: { personal: 'Personal', household: 'Household', business: 'Business' },
  fr: { personal: 'Personnel', household: 'Foyer', business: 'Entreprise' },
};

/** A thing that may need a reminder, before knowing who has already been told. */
interface Candidate extends DueItem {
  key: string;
  kind: 'soon' | 'late';
}

/** Late items older than this are not chased again: they were raised when they lapsed. */
const LATE_WINDOW_DAYS = 7;
/** FR-126: a document needs more notice than a bill — a licence or a policy takes time to renew. */
const DOCUMENT_DAYS_AHEAD = 30;

interface ExpiringCandidate extends ExpiringItem {
  key: string;
  kind: 'soon' | 'late';
}

/**
 * US-027: so obligations can be acted on before they are late. Once a day it gathers, per space,
 * what is due within the next days (bills, subscriptions, instalments, money promised to people)
 * and what has just passed unpaid, and emails each owner or administrator who wants reminders a
 * single digest — telling each person about each item once while it is coming, once if it lapses.
 */
@Injectable()
export class RemindersService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly clock: Clock,
    private readonly mail: MailQueue,
    private readonly requestDb: RequestDb,
    private readonly notifications: NotificationsService,
    private readonly attachments: AttachmentsService,
    private readonly insurance: InsuranceService,
  ) {}

  /** Only callers with the internal token may start a run; without a token configured, there is no such route. */
  assertInternal(token: string | undefined): void {
    const expected = this.env.INTERNAL_TOKEN;
    if (!expected) throw new AppError(HttpStatus.NOT_FOUND, 'not_found', 'Not found.');
    const a = Buffer.from(token ?? '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new AppError(HttpStatus.UNAUTHORIZED, 'unauthenticated', 'Missing or wrong internal token.');
    }
  }

  async run(): Promise<{ emails: number; items: number }> {
    const all = await this.db.select().from(spaces);
    let emails = 0;
    let items = 0;
    for (const space of all) {
      const people = await this.db
        .select({ user: users })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(
          and(
            eq(memberships.spaceId, space.id),
            eq(memberships.status, 'active'),
            inArray(memberships.role, ['owner', 'administrator']),
            isNotNull(users.emailVerifiedAt),
            isNull(users.deletedAt),
          ),
        );
      for (const { user } of people) {
        // US-033: each digest is read as its reader, so it never names what is private to someone else.
        const sent = await this.requestDb.asUser(user.id, async () => {
          const today = this.today(space.timezone);
          const candidates = await this.candidates(space.id, today);
          const documents = await this.documentCandidates(space.id, today);
          // US-083: the notification centre hears of every item, whatever the email preference — once each.
          await this.notifyItems(user.id, space, candidates, documents);
          // US-114: a policy about to end, or just lapsed — so cover does not lapse unnoticed.
          for (const p of await this.insurance.renewalsDue(space.id, today)) {
            await this.notifications.notify({
              userId: user.id,
              eventKey: `policy:${p.id}:${p.endsOn}:${p.when}`,
              kind: 'policy_renewing',
              spaceId: space.id,
              href: `/seguros#p-${p.id}`,
              details: { label: p.label, date: p.endsOn, when: p.when },
            });
          }
          if (!user.dueReminders) return 0;
          // US-084 / FR-171: the daily email carries only what this person wants right away from this space.
          const now = async (c: 'due' | 'documents') => (await this.notifications.modeFor(user.id, space.id, c)) === 'instant';
          const due = candidates.length === 0 || !(await now('due')) ? 0 : await this.tell(user, space, candidates);
          // US-064 / FR-126: documents about to expire, in an email of their own.
          return due + (documents.length === 0 || !(await now('documents')) ? 0 : await this.tellDocuments(user, space, documents));
        });
        if (sent > 0) {
          emails++;
          items += sent;
        }
      }
    }
    return { emails, items };
  }

  async preferences(user: User): Promise<{ dueReminders: boolean }> {
    return { dueReminders: user.dueReminders };
  }

  async setPreferences(user: User, input: { dueReminders: boolean }): Promise<{ dueReminders: boolean }> {
    const [row] = await this.db
      .update(users)
      .set({ dueReminders: input.dueReminders, updatedAt: this.clock.now() })
      .where(eq(users.id, user.id))
      .returning();
    return { dueReminders: row!.dueReminders };
  }

  // ---------------------------------------------------------------------------------------------

  /** What a space has coming due in the next days, and what lapsed in the last week. */
  private async candidates(spaceId: string, today: string): Promise<Candidate[]> {
    const ahead = addDays(today, this.env.REMINDER_DAYS_AHEAD);
    const since = addDays(today, -LATE_WINDOW_DAYS);
    const out: Candidate[] = [];
    for (const i of await instancesBetween(this.db, spaceId, since, ahead, today)) {
      if (i.state !== 'upcoming' && i.state !== 'due' && i.state !== 'lapsed') continue;
      const late = i.state === 'lapsed';
      out.push({
        key: `o:${i.obligationId}:${i.scheduledOn}`,
        kind: late ? 'late' : 'soon',
        label: i.payee,
        dueOn: i.dueOn,
        amountMinor: i.amountMinor,
        when: late ? 'late' : i.dueOn === today ? 'today' : 'soon',
      });
    }
    // Money promised to people counts too — what you owe them, not what they owe you.
    for (const a of await agreementsDue(this.db, spaceId, today, ahead)) {
      if (a.direction !== 'i_owe' || a.promisedOn < since) continue;
      out.push({
        key: `a:${a.id}:${a.promisedOn}`,
        kind: a.overdue ? 'late' : 'soon',
        label: a.counterparty,
        dueOn: a.promisedOn,
        amountMinor: a.outstandingMinor,
        when: a.overdue ? 'late' : a.promisedOn === today ? 'today' : 'soon',
      });
    }
    return out.sort((x, y) => x.dueOn.localeCompare(y.dueOn));
  }

  /** Documents that expire within the next weeks, or expired in the last week. */
  private async documentCandidates(spaceId: string, today: string): Promise<ExpiringCandidate[]> {
    const views = await this.attachments.expiringViews(spaceId, addDays(today, -LATE_WINDOW_DAYS), addDays(today, DOCUMENT_DAYS_AHEAD));
    return views.map((v) => {
      const late = v.expiresOn! < today;
      return {
        key: `d:${v.id}:${v.expiresOn}`,
        kind: late ? ('late' as const) : ('soon' as const),
        label: v.label ?? v.current.filename,
        target: v.target.label,
        expiresOn: v.expiresOn!,
        when: late ? ('late' as const) : v.expiresOn === today ? ('today' as const) : ('soon' as const),
      };
    });
  }

  /** As `tell`, for documents: each person hears about each document once while it is coming, once if it lapses. */
  private async tellDocuments(user: User, space: typeof spaces.$inferSelect, candidates: ExpiringCandidate[]): Promise<number> {
    const told = await this.db
      .select({ key: dueReminders.itemKey, kind: dueReminders.kind })
      .from(dueReminders)
      .where(and(eq(dueReminders.userId, user.id), inArray(dueReminders.itemKey, candidates.map((c) => c.key))));
    const already = new Set(told.map((t) => `${t.key}|${t.kind}`));
    const fresh = candidates.filter((c) => !already.has(`${c.key}|${c.kind}`));
    if (fresh.length === 0) return 0;
    const locale = user.locale as Locale;
    const words = SPACE_WORDS[locale];
    await this.db
      .insert(dueReminders)
      .values(fresh.map((c) => ({ userId: user.id, spaceId: space.id, itemKey: c.key, kind: c.kind, sentAt: this.clock.now() })))
      .onConflictDoNothing();
    await this.mail.enqueue({
      kind: 'documents-expiring',
      to: user.email,
      locale,
      spaceLabel: space.kind === 'personal' ? words.personal : `${words[space.kind]} · ${space.name ?? ''}`,
      items: fresh.map(({ label, target, expiresOn, when }) => ({ label, target, expiresOn, when })),
      url: new URL('/documentos', this.env.WEB_URL).toString(),
      preferencesUrl: new URL('/ajustes#avisos', this.env.WEB_URL).toString(),
    });
    return fresh.length;
  }

  /** Emails one person what they have not been told yet about this space. Returns how many items. */
  private async tell(user: User, space: typeof spaces.$inferSelect, candidates: Candidate[]): Promise<number> {
    const told = await this.db
      .select({ key: dueReminders.itemKey, kind: dueReminders.kind })
      .from(dueReminders)
      .where(
        and(
          eq(dueReminders.userId, user.id),
          inArray(
            dueReminders.itemKey,
            candidates.map((c) => c.key),
          ),
        ),
      );
    const already = new Set(told.map((t) => `${t.key}|${t.kind}`));
    const fresh = candidates.filter((c) => !already.has(`${c.key}|${c.kind}`));
    if (fresh.length === 0) return 0;
    const locale = user.locale as Locale;
    const words = SPACE_WORDS[locale];
    const spaceLabel = space.kind === 'personal' ? words.personal : `${words[space.kind]} · ${space.name ?? ''}`;
    // Recorded first: a crash after this sends nothing twice; a failed send is retried by the queue.
    await this.db
      .insert(dueReminders)
      .values(fresh.map((c) => ({ userId: user.id, spaceId: space.id, itemKey: c.key, kind: c.kind, sentAt: this.clock.now() })))
      .onConflictDoNothing();
    await this.mail.enqueue({
      kind: 'obligations-due',
      to: user.email,
      locale,
      spaceLabel,
      currency: space.functionalCurrency,
      items: fresh.map(({ label, dueOn, amountMinor, when }) => ({ label, dueOn, amountMinor, when })),
      totalMinor: fresh.reduce((s, c) => s + BigInt(c.amountMinor), 0n).toString(),
      url: new URL('/compromisos', this.env.WEB_URL).toString(),
      preferencesUrl: new URL('/ajustes#avisos', this.env.WEB_URL).toString(),
    });
    return fresh.length;
  }

  /**
   * US-083 / FR-170: one notification per item and per turn (coming, today, lapsed) — each leading to
   * its object, saying what is due and when. Delivered by key, so a rerun adds nothing (FR-172).
   */
  private async notifyItems(userId: string, space: typeof spaces.$inferSelect, due: Candidate[], documents: ExpiringCandidate[]): Promise<void> {
    for (const c of due) {
      const [type, id] = c.key.split(':') as [string, string];
      await this.notifications.notify({
        userId,
        eventKey: `due:${c.key}:${c.when}`,
        kind: type === 'a' ? 'promise_due' : 'obligation_due',
        spaceId: space.id,
        href: type === 'a' ? `/deudas#a-${id}` : `/compromisos#ob-${id}`,
        details: { label: c.label, date: c.dueOn, when: c.when, amountMinor: c.amountMinor, currency: space.functionalCurrency },
      });
    }
    for (const d of documents) {
      const id = d.key.split(':')[1]!;
      await this.notifications.notify({
        userId,
        eventKey: `due:${d.key}:${d.when}`,
        kind: 'document_expiring',
        spaceId: space.id,
        href: `/documentos#d-${id}`,
        details: { label: d.label, target: d.target, date: d.expiresOn, when: d.when },
      });
    }
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}
