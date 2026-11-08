import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { CommercialEventsService } from './events.service';
import { CohortReport, ConversionService, GATE } from './conversion.service';
import { assertInternalToken } from '../common/internal-token';
import { ENV, Env } from '../config/env';
import { CADENCES, PAYMENT_METHODS } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CheckoutService, OfferView, SubscriptionView } from './checkout.service';
import { BillingService, ChargeView, SlotView } from './billing.service';
import { ANCHORS } from './schedule';
import { Public, CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { SpacesService } from '../spaces/spaces.service';
import { CatalogueView, CatalogueService } from './catalogue.service';
import { EntitlementsService, SpacePlanView } from './entitlements.service';
import { DowngradeReport, DowngradeService } from './downgrade.service';

/** E14: GET /v1/plans?market= — the catalogue, public (FR-152: the price is shown before anything else). */
@Controller('plans')
export class PlansController {
  constructor(private readonly catalogue: CatalogueService) {}

  @Public()
  @Get()
  async list(@Query('market') market?: string): Promise<{ catalogue: CatalogueView }> {
    return { catalogue: await this.catalogue.current(market ?? 'DO') };
  }
}

/** GET /v1/spaces/:id/plan — what this space is on, its trial, and what it may do. */
@Controller('spaces/:id/plan')
export class SpacePlanController {
  constructor(
    private readonly entitlements: EntitlementsService,
    private readonly spaces: SpacesService,
    private readonly downgrades: DowngradeService,
  ) {}

  @Get()
  async get(@CurrentSession() auth: ActiveSession, @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string): Promise<{ plan: SpacePlanView }> {
    await this.spaces.requireMembership(auth.user.id, spaceId);
    return { plan: await this.entitlements.view(spaceId) };
  }

  /** US-078: what the space has from its paid plan — kept — and what a downgrade asks, if anything. */
  @Get('downgrade')
  async downgrade(@CurrentSession() auth: ActiveSession, @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string): Promise<{ report: DowngradeReport }> {
    return { report: await this.downgrades.report(auth.user.id, spaceId) };
  }
}

const OfferQuery = z.object({ cadence: z.enum(CADENCES), method: z.enum(PAYMENT_METHODS) });
class OfferQueryDto extends createZodDto(OfferQuery) {}
const CheckoutSchema = z.object({ offerId: z.uuid(), acknowledged: z.array(z.string().max(30)).max(10) });
class CheckoutDto extends createZodDto(CheckoutSchema) {}

const AnchorQuery = z.object({ anchor: z.enum(ANCHORS).default('payday') });
class AnchorQueryDto extends createZodDto(AnchorQuery) {}
const PaymentMethodSchema = z.object({ token: z.string().min(1).max(200), anchor: z.enum(ANCHORS).optional() });
class PaymentMethodDto extends createZodDto(PaymentMethodSchema) {}

/** US-076: who charges cards here, and whether it is pretend. */
@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('provider')
  provider(): { provider: string; testMode: boolean; connected: boolean } {
    return this.billing.info();
  }
}

/** US-075: the offer for this space's plan, and the checkout that can only confirm it. Owner only. */
@Controller('spaces/:id/subscription')
export class SubscriptionController {
  constructor(
    private readonly checkout: CheckoutService,
    private readonly billing: BillingService,
  ) {}

  /** US-076: the charges that would follow, from the first day the trial does not cover. */
  @Get('schedule')
  async schedule(@CurrentSession() auth: ActiveSession, @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string, @Query() q: AnchorQueryDto): Promise<{ startsOn: string; charges: SlotView[] }> {
    return this.billing.preview(auth.user.id, spaceId, q.anchor);
  }

  /** US-076: the card from the provider's form; the subscription starts, and a first charge due today is made now. */
  @Post('payment-method')
  @HttpCode(HttpStatus.OK)
  async paymentMethod(
    @CurrentSession() auth: ActiveSession,
    @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string,
    @Body() body: PaymentMethodDto,
  ): Promise<{ startsOn: string; charges: SlotView[]; card: { brand: string; last4: string } }> {
    return this.billing.attach(auth.user.id, spaceId, body);
  }

  /** US-077: what cancelling does — shown before it is done. */
  @Get('cancellation')
  async cancellation(@CurrentSession() auth: ActiveSession, @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string) {
    return { cancellation: await this.billing.cancellation(auth.user.id, spaceId) };
  }

  @Post('cancel')
  @HttpCode(HttpStatus.OK)
  async cancel(@CurrentSession() auth: ActiveSession, @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string): Promise<{ effectiveOn: string }> {
    return this.billing.cancel(auth.user.id, spaceId);
  }

  @Post('resume')
  @HttpCode(HttpStatus.NO_CONTENT)
  async resume(@CurrentSession() auth: ActiveSession, @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string): Promise<void> {
    await this.billing.resume(auth.user.id, spaceId);
  }

  @Get('charges')
  async charges(@CurrentSession() auth: ActiveSession, @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string): Promise<{ charges: ChargeView[] }> {
    return { charges: await this.billing.history(auth.user.id, spaceId) };
  }

  @Get()
  async current(@CurrentSession() auth: ActiveSession, @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string): Promise<{ subscription: SubscriptionView | null }> {
    return { subscription: await this.checkout.current(auth.user.id, spaceId) };
  }

  /** GET — but it records the offer, so the checkout can prove what was shown. */
  @Get('offer')
  async offer(@CurrentSession() auth: ActiveSession, @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string, @Query() q: OfferQueryDto): Promise<{ offer: OfferView }> {
    return { offer: await this.checkout.offer(auth.user.id, spaceId, q.cadence, q.method) };
  }

  @Post('checkout')
  @HttpCode(HttpStatus.CREATED)
  async confirm(
    @CurrentSession() auth: ActiveSession,
    @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string,
    @Body() body: CheckoutDto,
    @Req() req: { id?: string },
  ): Promise<{ subscription: SubscriptionView }> {
    return { subscription: await this.checkout.checkout(auth.user.id, spaceId, body, typeof req.id === 'string' ? req.id : null) };
  }
}

const EventSchema = z.object({ kind: z.literal('price_page_view') });
class EventDto extends createZodDto(EventSchema) {}
const PromotionSchema = z.object({ name: z.string().trim().min(1).max(120), startsOn: z.iso.date(), endsOn: z.iso.date() });
class PromotionDto extends createZodDto(PromotionSchema) {}

/** US-080: what a person's own browser may report — only that they looked at the prices. */
@Controller('commercial')
export class CommercialEventsController {
  constructor(private readonly events: CommercialEventsService) {}

  @Post('events')
  @HttpCode(HttpStatus.NO_CONTENT)
  async record(@CurrentSession() auth: ActiveSession, @Body() body: EventDto): Promise<void> {
    await this.events.record(auth.user.id, body.kind);
  }
}

/** US-080 / FR-159, FR-160: for the people who set prices — behind the internal token, never public. */
@Controller('internal/commercial')
export class ConversionController {
  constructor(
    private readonly conversion: ConversionService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Get('conversion')
  async report(@Headers('x-internal-token') token: string | undefined): Promise<{ gate: typeof GATE; cohorts: CohortReport[] }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { gate: GATE, cohorts: await this.conversion.report() };
  }

  @Public()
  @Post('promotions')
  @HttpCode(HttpStatus.CREATED)
  async promote(@Headers('x-internal-token') token: string | undefined, @Body() body: PromotionDto): Promise<{ id: string }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return this.conversion.promote(body);
  }
}
