import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type Capability, CAPABILITY_KINDS, type Locale, PAID_PLAN_FOR_KIND, type Plan, PLAN_CAPABILITIES, TRIAL_DAYS, TRIAL_REMINDER_DAY } from '@ufe/shared';
import { and, eq, gt, inArray, isNull, lte } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { spacePlans, spaces, type SpaceKind, subscriptions, users } from '../db/schema';
import { ENV, Env } from '../config/env';
import { MailQueue } from '../mail/mail-queue';
import { NotificationsService } from '../notifications/notifications.service';

export interface SpacePlanView {
  /** What the space is on now: its paid plan while the trial lasts, Gratis after. */
  plan: Plan;
  /** The paid plan this kind of space has. */
  paidPlan: Exclude<Plan, 'gratis'>;
  /** 'active': paid up to `paidThrough` (US-076). */
  status: 'trial' | 'active' | 'free';
  paidThrough: string | null;
  trialEndsAt: string | null;
  /** Whole days left in the trial, today counted; 0 once it is over. */
  trialDaysLeft: number;
  capabilities: Capability[];
  kind: SpaceKind;
}

type Executor = Pick<Database, 'insert'>;

const SPACE_WORDS: Record<Locale, string> = { es: 'tu espacio personal', en: 'your personal space', fr: 'votre espace personnel' };

/** FR-156: every new space starts a trial of its paid plan — no card, nothing to cancel. */
export async function startTrial(db: Executor, spaceId: string, kind: SpaceKind, now: Date): Promise<void> {
  await db
    .insert(spacePlans)
    .values({ spaceId, plan: PAID_PLAN_FOR_KIND[kind], trialStartedAt: now, trialEndsAt: new Date(now.getTime() + TRIAL_DAYS * 86_400_000), createdAt: now })
    .onConflictDoNothing();
}

/**
 * E14 / FR-153, FR-156: what a space may do, decided on the server from its plan. Nothing here ever
 * deletes or hides data: a gate refuses a new write, and everything already recorded stays readable.
 */
@Injectable()
export class EntitlementsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly clock: Clock,
    private readonly mail: MailQueue,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * FR-156: exactly one reminder, at day 11, to the space's owner — what ends, when, and that nothing
   * is lost. Marked as sent in the same statement that picks it, so two runs never send it twice.
   */
  async remindTrials(): Promise<number> {
    const now = this.clock.now();
    const dueFrom = new Date(now.getTime() - TRIAL_REMINDER_DAY * 86_400_000);
    const claimed = await this.db
      .update(spacePlans)
      .set({ trialRemindedAt: now })
      .where(and(isNull(spacePlans.trialRemindedAt), lte(spacePlans.trialStartedAt, dueFrom), gt(spacePlans.trialEndsAt, now)))
      .returning({ spaceId: spacePlans.spaceId, plan: spacePlans.plan, endsAt: spacePlans.trialEndsAt });
    for (const c of claimed) {
      const [row] = await this.db
        .select({ kind: spaces.kind, name: spaces.name, email: users.email, locale: users.locale, deletedAt: users.deletedAt, ownerId: users.id })
        .from(spaces)
        .innerJoin(users, eq(users.id, spaces.ownerUserId))
        .where(eq(spaces.id, c.spaceId));
      if (!row || row.deletedAt) continue;
      const locale = (['es', 'en', 'fr'].includes(row.locale) ? row.locale : 'es') as Locale;
      await this.mail.enqueue({
        kind: 'trial-ending',
        to: row.email,
        locale,
        plan: c.plan as 'personal' | 'hogar' | 'negocio',
        spaceLabel: row.kind === 'personal' ? SPACE_WORDS[locale] : (row.name ?? SPACE_WORDS[locale]),
        endsAt: c.endsAt!.toISOString(),
        url: new URL('/ajustes', this.env.WEB_URL).toString(),
      });
      // US-083: and in the notification centre, leading to the plan.
      await this.notifications.notify({
        userId: row.ownerId,
        eventKey: `trial:${c.spaceId}`,
        kind: 'trial_ending',
        spaceId: c.spaceId,
        href: '/ajustes#plan',
        details: { plan: c.plan, date: c.endsAt!.toISOString().slice(0, 10) },
      });
    }
    return claimed.length;
  }

  async view(spaceId: string): Promise<SpacePlanView> {
    const [row] = await this.db
      .select({ kind: spaces.kind, timezone: spaces.timezone, plan: spacePlans.plan, trialEndsAt: spacePlans.trialEndsAt })
      .from(spaces)
      .leftJoin(spacePlans, eq(spacePlans.spaceId, spaces.id))
      .where(eq(spaces.id, spaceId));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'space_not_found', 'No such space.');
    const paidPlan = PAID_PLAN_FOR_KIND[row.kind];
    const now = this.clock.now();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: row.timezone }).format(now);
    // US-076: a paid period, charged and not yet over, unlocks the plan — before, during or after the trial.
    const [paid] = await this.db
      .select({ paidThrough: subscriptions.paidThrough })
      .from(subscriptions)
      .where(and(eq(subscriptions.spaceId, spaceId), inArray(subscriptions.status, ['active', 'past_due']), gt(subscriptions.paidThrough, today)));
    const ends = row.trialEndsAt?.getTime() ?? null;
    const inTrial = ends !== null && now.getTime() < ends;
    const status: SpacePlanView['status'] = paid ? 'active' : inTrial ? 'trial' : 'free';
    const plan: Plan = status === 'free' ? 'gratis' : paidPlan;
    return {
      plan,
      paidPlan,
      status,
      paidThrough: paid?.paidThrough ?? null,
      trialEndsAt: row.trialEndsAt?.toISOString() ?? null,
      trialDaysLeft: inTrial ? Math.ceil((ends - now.getTime()) / 86_400_000) : 0,
      capabilities: [...PLAN_CAPABILITIES[plan]],
      kind: row.kind,
    };
  }

  /** FR-153 / AC-14.3, AC-14.9: refused by the API, with what would allow it. */
  async require(spaceId: string, capability: Capability): Promise<void> {
    const v = await this.view(spaceId);
    // Where the thing does not exist for this kind of space, the route says so itself.
    if (!CAPABILITY_KINDS[capability].includes(v.kind) || v.capabilities.includes(capability)) return;
    throw new AppError(HttpStatus.PAYMENT_REQUIRED, 'plan_required', `This needs the ${v.paidPlan} plan.`, {
      capability,
      plan: v.paidPlan,
      current: v.plan,
      trialEndedAt: v.status === 'free' ? v.trialEndsAt : null,
    });
  }
}
