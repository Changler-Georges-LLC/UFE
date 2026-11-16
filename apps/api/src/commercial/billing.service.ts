import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Cadence } from '@ufe/shared';
import { and, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { charges, spacePlans, spaces, subscriptions } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { PaymentProvider } from './payment-provider';
import { CommercialEventsService } from './events.service';
import { NotificationsService } from '../notifications/notifications.service';
import { type Anchor, type ChargeSlot, periodAt, schedule } from './schedule';

export interface SlotView {
  dueOn: string;
  periodStart: string;
  periodEnd: string;
  amountMinor: string;
  prorated: boolean;
}

export interface ChargeView extends SlotView {
  status: 'pending' | 'succeeded' | 'failed';
  failureReason: string | null;
}

const slotView = (s: ChargeSlot): SlotView => ({ dueOn: s.dueOn, periodStart: s.periodStart, periodEnd: s.periodEnd, amountMinor: s.amountMinor.toString(), prorated: s.prorated });

/**
 * US-076 / FR-151: charging a card on the days the money arrives. The schedule is shown before a card
 * is attached; the first charge falls the day the trial ends, for the days to the next charge day
 * only; every later one lands on a charge day. One charge per period, whatever runs twice.
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger('Billing');

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly provider: PaymentProvider,
    private readonly events: CommercialEventsService,
    private readonly notifications: NotificationsService,
  ) {}

  info(): { provider: string; testMode: boolean; connected: boolean } {
    return { provider: this.provider.name, testMode: this.provider.testMode, connected: this.provider.name !== 'none' };
  }

  /** What would be charged, and when, from the first day not covered by the trial. */
  async preview(userId: string, spaceId: string, anchor: Anchor): Promise<{ startsOn: string; charges: SlotView[] }> {
    await this.spaces.requirePermission(userId, spaceId, 'space.billing');
    const sub = await this.awaiting(spaceId);
    const startsOn = await this.firstDay(spaceId);
    return { startsOn, charges: schedule(sub.cadence as Cadence, sub.amountMinor, startsOn, 4, anchor).map(slotView) };
  }

  /** The card, from the provider's own form, attached; the subscription starts on its first day. */
  async attach(userId: string, spaceId: string, input: { token: string; anchor?: Anchor }): Promise<{ startsOn: string; charges: SlotView[]; card: { brand: string; last4: string } }> {
    await this.spaces.requirePermission(userId, spaceId, 'space.billing');
    if (this.provider.name === 'none') throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, 'payments_unavailable', 'Card payments are not connected yet; nothing can be charged.');
    const sub = await this.awaiting(spaceId);
    if (sub.method !== 'card') throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'not_card', 'This order is paid by transfer against an invoice, not by card.');
    const anchor: Anchor = input.anchor ?? 'payday';
    const mandate = await this.provider.attach(input.token);
    if (!mandate) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'card_rejected', 'The card was not accepted.');
    const startsOn = await this.firstDay(spaceId);
    await this.db
      .update(subscriptions)
      .set({ status: 'active', anchor: sub.cadence === 'quincenal' ? anchor : null, startsOn, mandate })
      .where(eq(subscriptions.id, sub.id));
    // A first day that is today is charged now, not tomorrow.
    await this.chargeDue([sub.id]);
    return { startsOn, charges: schedule(sub.cadence as Cadence, sub.amountMinor, startsOn, 4, anchor).map(slotView), card: { brand: mandate.brand, last4: mandate.last4 } };
  }

  /**
   * US-077 / FR-158: what cancelling would do, shown before it is done — the day it takes effect (the end
   * of what is already paid, or today when nothing is), and that nothing is deleted.
   */
  async cancellation(userId: string, spaceId: string): Promise<{ effectiveOn: string; immediate: boolean; dataKept: true; chargesStop: true }> {
    await this.spaces.requirePermission(userId, spaceId, 'space.billing');
    const { sub, today } = await this.open(spaceId);
    const effectiveOn = sub.paidThrough && sub.paidThrough > today ? sub.paidThrough : today;
    return { effectiveOn, immediate: effectiveOn === today, dataKept: true, chargesStop: true };
  }

  /** Self-service, no one to call: no charge from now on; the plan lasts until the paid period ends. */
  async cancel(userId: string, spaceId: string): Promise<{ effectiveOn: string }> {
    const { effectiveOn, immediate } = await this.cancellation(userId, spaceId);
    const { sub } = await this.open(spaceId);
    await this.db
      .update(subscriptions)
      .set({ cancelAt: effectiveOn, cancelledAt: this.clock.now(), ...(immediate ? { status: 'cancelled' as const } : {}) })
      .where(eq(subscriptions.id, sub.id));
    return { effectiveOn };
  }

  /** Changed your mind before the date: the plan simply continues — nothing is charged twice. */
  async resume(userId: string, spaceId: string): Promise<void> {
    await this.spaces.requirePermission(userId, spaceId, 'space.billing');
    const { sub } = await this.open(spaceId);
    if (!sub.cancelAt) throw new AppError(HttpStatus.CONFLICT, 'not_cancelled', 'This subscription is not cancelled.');
    await this.db.update(subscriptions).set({ cancelAt: null, cancelledAt: null }).where(eq(subscriptions.id, sub.id));
  }

  private async open(spaceId: string) {
    const [row] = await this.db
      .select({ sub: subscriptions, timezone: spaces.timezone })
      .from(subscriptions)
      .innerJoin(spaces, eq(spaces.id, subscriptions.spaceId))
      .where(and(eq(subscriptions.spaceId, spaceId), inArray(subscriptions.status, ['awaiting_payment', 'active', 'past_due'])));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'no_subscription', 'This space has no subscription to cancel.');
    return { sub: row.sub, today: this.today(row.timezone) };
  }

  async history(userId: string, spaceId: string): Promise<ChargeView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'space.billing');
    const rows = await this.db.select().from(charges).where(eq(charges.spaceId, spaceId)).orderBy(charges.periodStart);
    return rows.map((r) => ({ dueOn: r.dueOn, periodStart: r.periodStart, periodEnd: r.periodEnd, amountMinor: r.amountMinor.toString(), prorated: r.prorated, status: r.status, failureReason: r.failureReason }));
  }

  /** The daily run: every subscription whose period started today or earlier and is not charged yet. */
  async runDue(): Promise<number> {
    const subs = await this.db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(and(inArray(subscriptions.status, ['active', 'past_due']), isNotNull(subscriptions.mandate), isNotNull(subscriptions.startsOn)));
    return this.chargeDue(subs.map((s) => s.id));
  }

  private async chargeDue(ids: string[]): Promise<number> {
    let charged = 0;
    for (const id of ids) {
      const [row] = await this.db
        .select({ sub: subscriptions, timezone: spaces.timezone })
        .from(subscriptions)
        .innerJoin(spaces, eq(spaces.id, subscriptions.spaceId))
        .where(eq(subscriptions.id, id));
      const sub = row?.sub;
      const mandate = sub?.mandate;
      const startsOn = sub?.startsOn;
      if (!row || !sub || !mandate || !startsOn) continue;
      const today = this.today(row.timezone);
      // US-077: a cancelled subscription ends on its day, and nothing from that day on is charged.
      if (sub.cancelAt && today >= sub.cancelAt) {
        await this.db.update(subscriptions).set({ status: 'ended' }).where(eq(subscriptions.id, sub.id));
        continue;
      }
      const slot = periodAt(sub.cadence as Cadence, sub.amountMinor, startsOn, today, (sub.anchor ?? 'payday') as Anchor);
      if (!slot || (sub.cancelAt && slot.periodStart >= sub.cancelAt)) continue;
      const key = `${sub.id}:${slot.periodStart}`;
      // The row is the lock: whoever inserts it charges; a second run finds it and does nothing.
      const [claimed] = await this.db
        .insert(charges)
        .values({
          spaceId: sub.spaceId,
          subscriptionId: sub.id,
          periodStart: slot.periodStart,
          periodEnd: slot.periodEnd,
          dueOn: slot.dueOn,
          amountMinor: slot.amountMinor,
          currency: sub.currency,
          prorated: slot.prorated,
          status: 'pending',
          idempotencyKey: key,
          provider: this.provider.name,
          createdAt: this.clock.now(),
        })
        .onConflictDoNothing()
        .returning({ id: charges.id });
      if (!claimed) continue;
      const outcome = await this.provider.charge({ mandate, amountMinor: slot.amountMinor, currency: sub.currency, idempotencyKey: key, description: `UFE ${sub.plan} ${slot.periodStart}–${slot.periodEnd}` });
      const now = this.clock.now();
      if (outcome.status === 'succeeded') {
        await this.db.update(charges).set({ status: 'succeeded', providerRef: outcome.providerRef, settledAt: now }).where(eq(charges.id, claimed.id));
        // US-080: the first payment of a subscription is a conversion — counted once, for whoever bought it.
        const [prior] = await this.db
          .select({ id: charges.id })
          .from(charges)
          .where(and(eq(charges.subscriptionId, sub.id), eq(charges.status, 'succeeded'), ne(charges.id, claimed.id)))
          .limit(1);
        await this.db.update(subscriptions).set({ status: 'active', paidThrough: slot.periodEnd }).where(eq(subscriptions.id, sub.id));
        if (!prior) await this.events.record(sub.consent.userId, 'conversion', { cadence: sub.cadence, method: sub.method, catalogueVersion: sub.catalogueVersion });
        charged++;
      } else {
        await this.db.update(charges).set({ status: 'failed', providerRef: outcome.providerRef, failureReason: outcome.reason, settledAt: now }).where(eq(charges.id, claimed.id));
        await this.db.update(subscriptions).set({ status: 'past_due' }).where(eq(subscriptions.id, sub.id));
        this.logger.warn(`charge failed for subscription ${sub.id}: ${outcome.reason}`);
        // US-083: the owner who bought it hears of it once, and is taken to the plan's page.
        await this.notifications.notify({
          userId: sub.consent.userId,
          eventKey: `charge:${claimed.id}`,
          kind: 'charge_failed',
          spaceId: sub.spaceId,
          href: '/planes/pagar',
          details: { amountMinor: slot.amountMinor.toString(), currency: sub.currency, date: slot.dueOn },
        });
      }
    }
    return charged;
  }

  private async awaiting(spaceId: string) {
    const [sub] = await this.db.select().from(subscriptions).where(and(eq(subscriptions.spaceId, spaceId), eq(subscriptions.status, 'awaiting_payment')));
    if (!sub) throw new AppError(HttpStatus.NOT_FOUND, 'no_order', 'There is no order waiting for payment in this space.');
    return sub;
  }

  /** The first day the subscription pays for: the day the trial ends, or today if it has. */
  private async firstDay(spaceId: string): Promise<string> {
    const [row] = await this.db
      .select({ timezone: spaces.timezone, trialEndsAt: spacePlans.trialEndsAt })
      .from(spaces)
      .leftJoin(spacePlans, eq(spacePlans.spaceId, spaces.id))
      .where(eq(spaces.id, spaceId));
    const today = this.today(row!.timezone);
    const trialEnd = row?.trialEndsAt ? this.dayIn(row.timezone, row.trialEndsAt) : today;
    return trialEnd > today ? trialEnd : today;
  }

  private today(timezone: string): string {
    return this.dayIn(timezone, this.clock.now());
  }

  private dayIn(timezone: string, at: Date): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(at);
  }
}
