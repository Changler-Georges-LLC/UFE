import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CADENCE_MONTHS, type Cadence, DISCLOSURES, type Disclosure, methodsFor, PAID_PLAN_FOR_KIND, type PaymentMethod } from '@ufe/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { checkoutOffers, planCatalogues, planPrices, subscriptions, type SubscriptionStatus } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { CommercialEventsService } from './events.service';

/** An offer is good for this long: long enough to read it, short enough that a price change is not missed. */
const OFFER_TTL_MS = 30 * 60_000;

export interface OfferView {
  id: string;
  plan: string;
  cadence: Cadence;
  method: PaymentMethod;
  catalogueVersion: number;
  placeholder: boolean;
  currency: string;
  amountMinor: string;
  periodMonths: number;
  /** FR-152: every cadence of this plan, so the choice is made seeing all of them. */
  cadences: { cadence: Cadence; amountMinor: string; methods: PaymentMethod[] }[];
  renewal: { automatic: true; every: Cadence; until: 'cancelled' };
  cancellation: { selfService: true; path: string; takesEffect: 'period_end'; dataKept: true };
  disclosures: Disclosure[];
  expiresAt: string;
}

export interface SubscriptionView {
  id: string;
  plan: string;
  cadence: Cadence;
  method: PaymentMethod;
  amountMinor: string;
  currency: string;
  status: SubscriptionStatus;
  catalogueVersion: number;
  acknowledged: string[];
  createdAt: string;
  /** US-076: the fortnight's charge days, the first day paid for, how far it is paid, and the card. */
  anchor: string | null;
  startsOn: string | null;
  paidThrough: string | null;
  card: { brand: string; last4: string } | null;
  /** US-077: cancelled — the plan lasts until this day, and nothing is charged from it on. */
  cancelAt: string | null;
}

/**
 * US-075 / FR-151, FR-152, AC-14.1, AC-14.2: nothing is bought without seeing the price, every cadence,
 * the renewal terms and the way to cancel — and saying so, each one. The server makes the offer, so
 * what is confirmed is exactly what was shown; the person's acknowledgements are stored with it.
 */
@Injectable()
export class CheckoutService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly events: CommercialEventsService,
  ) {}

  async offer(userId: string, spaceId: string, cadence: Cadence, method: PaymentMethod): Promise<OfferView> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'space.billing');
    refuseMethod(cadence, method);
    const plan = PAID_PLAN_FOR_KIND[space.kind];
    const catalogue = await this.latest();
    const prices = await this.db.select().from(planPrices).where(and(eq(planPrices.version, catalogue.version), eq(planPrices.plan, plan)));
    const price = prices.find((p) => p.cadence === cadence);
    if (!price) throw new AppError(HttpStatus.NOT_FOUND, 'price_not_found', 'This plan has no price for that cadence.');
    const now = this.clock.now();
    const [row] = await this.db
      .insert(checkoutOffers)
      .values({ spaceId, userId, catalogueVersion: catalogue.version, plan, cadence, method, amountMinor: price.amountMinor, currency: catalogue.currency, createdAt: now, expiresAt: new Date(now.getTime() + OFFER_TTL_MS) })
      .returning();
    // US-080: the cadence and method a person looked at.
    await this.events.record(userId, 'offer_view', { spaceKind: space.kind, cadence, method, catalogueVersion: catalogue.version });
    const order = (c: string) => Object.keys(CADENCE_MONTHS).indexOf(c);
    return {
      id: row!.id,
      plan,
      cadence,
      method,
      catalogueVersion: catalogue.version,
      placeholder: catalogue.placeholder,
      currency: catalogue.currency,
      amountMinor: price.amountMinor.toString(),
      periodMonths: CADENCE_MONTHS[cadence],
      cadences: prices
        .sort((a, b) => order(a.cadence) - order(b.cadence))
        .map((p) => ({ cadence: p.cadence as Cadence, amountMinor: p.amountMinor.toString(), methods: [...methodsFor(p.cadence as Cadence)] })),
      renewal: { automatic: true, every: cadence, until: 'cancelled' },
      cancellation: { selfService: true, path: '/ajustes#plan', takesEffect: 'period_end', dataKept: true },
      disclosures: [...DISCLOSURES],
      expiresAt: row!.expiresAt.toISOString(),
    };
  }

  /** AC-14.1: every disclosure acknowledged, or no purchase. AC-14.2: fortnightly by card only. */
  async checkout(userId: string, spaceId: string, input: { offerId: string; acknowledged: string[] }, requestId: string | null): Promise<SubscriptionView> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'space.billing');
    const [offer] = await this.db.select().from(checkoutOffers).where(and(eq(checkoutOffers.id, input.offerId), eq(checkoutOffers.spaceId, spaceId)));
    if (!offer) throw new AppError(HttpStatus.NOT_FOUND, 'offer_not_found', 'No such offer for this space.');
    const now = this.clock.now();
    if (offer.expiresAt.getTime() <= now.getTime()) throw new AppError(HttpStatus.CONFLICT, 'offer_expired', 'This offer has expired; see the price again.');
    if ((await this.latest()).version !== offer.catalogueVersion) throw new AppError(HttpStatus.CONFLICT, 'offer_stale', 'Prices changed since this offer; see the new price.');
    refuseMethod(offer.cadence as Cadence, offer.method as PaymentMethod);
    const missing = DISCLOSURES.filter((d) => !input.acknowledged.includes(d));
    if (missing.length) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'disclosure_missing', 'Each of price, cadences, renewal terms and cancellation must be seen and accepted.', { missing });
    }
    const [open] = await this.db.select({ id: subscriptions.id }).from(subscriptions).where(and(eq(subscriptions.spaceId, spaceId), sql`${subscriptions.status} in ('awaiting_payment', 'active', 'past_due')`));
    if (open) throw new AppError(HttpStatus.CONFLICT, 'subscription_exists', 'This space already has a subscription.');
    const [row] = await this.db
      .insert(subscriptions)
      .values({
        spaceId,
        offerId: offer.id,
        plan: offer.plan,
        cadence: offer.cadence,
        method: offer.method,
        catalogueVersion: offer.catalogueVersion,
        amountMinor: offer.amountMinor,
        currency: offer.currency,
        status: 'awaiting_payment',
        consent: { acknowledged: [...DISCLOSURES], at: now.toISOString(), userId, requestId },
        createdAt: now,
      })
      .returning();
    await this.events.record(userId, 'checkout', { spaceKind: space.kind, cadence: offer.cadence, method: offer.method, catalogueVersion: offer.catalogueVersion });
    return toView(row!);
  }

  async current(userId: string, spaceId: string): Promise<SubscriptionView | null> {
    await this.spaces.requireMembership(userId, spaceId);
    const [row] = await this.db.select().from(subscriptions).where(eq(subscriptions.spaceId, spaceId)).orderBy(desc(subscriptions.createdAt)).limit(1);
    return row ? toView(row) : null;
  }

  private async latest() {
    const [cat] = await this.db.select().from(planCatalogues).where(eq(planCatalogues.market, 'DO')).orderBy(desc(planCatalogues.version)).limit(1);
    if (!cat) throw new AppError(HttpStatus.NOT_FOUND, 'market_not_found', 'No plans for this market.');
    return cat;
  }
}

/** FR-151 / AC-14.2: the reason is the answer. */
function refuseMethod(cadence: Cadence, method: PaymentMethod): void {
  if (!methodsFor(cadence).includes(method)) {
    throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'cadence_card_only', 'Fortnightly is paid by card only, renewing on its own; there is no invoice for it.', { cadence, allowed: methodsFor(cadence) });
  }
}

function toView(r: typeof subscriptions.$inferSelect): SubscriptionView {
  return {
    id: r.id,
    plan: r.plan,
    cadence: r.cadence as Cadence,
    method: r.method as PaymentMethod,
    amountMinor: r.amountMinor.toString(),
    currency: r.currency,
    status: r.status,
    catalogueVersion: r.catalogueVersion,
    acknowledged: r.consent.acknowledged,
    createdAt: r.createdAt.toISOString(),
    anchor: r.anchor,
    startsOn: r.startsOn,
    paidThrough: r.paidThrough,
    card: r.mandate ? { brand: r.mandate.brand, last4: r.mandate.last4 } : null,
    cancelAt: r.cancelAt,
  };
}
