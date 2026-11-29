import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { FEEDBACK_DAILY_LIMIT, type FeedbackCategory, type Locale } from '@ufe/shared';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { ENV, Env } from '../config/env';
import { Database, DB } from '../db/database';
import { feedback, type User, users } from '../db/schema';
import { MailQueue } from '../mail/mail-queue';

export interface FeedbackInput {
  category: FeedbackCategory;
  message: string;
  page?: string;
  locale: Locale;
  contactAllowed: boolean;
}

export interface FeedbackView {
  id: string;
  category: FeedbackCategory;
  message: string;
  page: string | null;
  contactAllowed: boolean;
  createdAt: string;
}

/** For the team: every message, newest first, with who sent it. */
export interface FeedbackForTeam extends FeedbackView {
  fromEmail: string;
  locale: Locale;
}

type Row = typeof feedback.$inferSelect;

/**
 * A person's feedback to the team. It is kept, emailed to the team's inbox when one is set, and listed back to the
 * person. A path is kept only as a path: no query string or host, which could carry something private.
 */
@Injectable()
export class FeedbackService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly mail: MailQueue,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async send(user: User, input: FeedbackInput): Promise<FeedbackView> {
    const now = this.clock.now();
    const [recent] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(feedback)
      .where(and(eq(feedback.userId, user.id), gt(feedback.createdAt, new Date(now.getTime() - 86_400_000))));
    if ((recent?.n ?? 0) >= FEEDBACK_DAILY_LIMIT) {
      throw new AppError(HttpStatus.TOO_MANY_REQUESTS, 'feedback_limit', 'That is a lot of messages for one day; please send the rest tomorrow.', { limit: FEEDBACK_DAILY_LIMIT });
    }
    const [row] = await this.db
      .insert(feedback)
      .values({ userId: user.id, category: input.category, message: input.message.trim(), page: pathOnly(input.page), locale: input.locale, contactAllowed: input.contactAllowed, createdAt: now })
      .returning();
    if (this.env.FEEDBACK_EMAIL) {
      await this.mail.enqueue({
        kind: 'feedback-received',
        to: this.env.FEEDBACK_EMAIL,
        locale: 'es',
        fromEmail: user.email,
        contactAllowed: row!.contactAllowed,
        category: row!.category,
        message: row!.message,
        page: row!.page,
        senderLocale: row!.locale,
        sentAt: now.toISOString(),
      });
    }
    return view(row!);
  }

  async mine(user: User): Promise<FeedbackView[]> {
    const rows = await this.db.select().from(feedback).where(eq(feedback.userId, user.id)).orderBy(desc(feedback.createdAt)).limit(50);
    return rows.map(view);
  }

  async all(limit: number): Promise<FeedbackForTeam[]> {
    const rows = await this.db.select({ f: feedback, email: users.email }).from(feedback).innerJoin(users, eq(users.id, feedback.userId)).orderBy(desc(feedback.createdAt)).limit(limit);
    return rows.map(({ f, email }) => ({ ...view(f), fromEmail: email, locale: f.locale }));
  }
}

function view(r: Row): FeedbackView {
  return { id: r.id, category: r.category, message: r.message, page: r.page, contactAllowed: r.contactAllowed, createdAt: r.createdAt.toISOString() };
}

/** "/ventas?x=1#y" → "/ventas"; anything that is not a site path is dropped. */
export function pathOnly(page: string | undefined): string | null {
  if (!page) return null;
  const path = page.split(/[?#]/)[0]!.trim();
  return path.startsWith('/') && !path.startsWith('//') && path.length <= 200 ? path : null;
}
