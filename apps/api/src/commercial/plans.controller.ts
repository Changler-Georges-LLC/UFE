import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { CADENCES, PAYMENT_METHODS } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CheckoutService, OfferView, SubscriptionView } from './checkout.service';
import { Public, CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { SpacesService } from '../spaces/spaces.service';
import { CatalogueView, CatalogueService } from './catalogue.service';
import { EntitlementsService, SpacePlanView } from './entitlements.service';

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
  ) {}

  @Get()
  async get(@CurrentSession() auth: ActiveSession, @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string): Promise<{ plan: SpacePlanView }> {
    await this.spaces.requireMembership(auth.user.id, spaceId);
    return { plan: await this.entitlements.view(spaceId) };
  }
}

const OfferQuery = z.object({ cadence: z.enum(CADENCES), method: z.enum(PAYMENT_METHODS) });
class OfferQueryDto extends createZodDto(OfferQuery) {}
const CheckoutSchema = z.object({ offerId: z.uuid(), acknowledged: z.array(z.string().max(30)).max(10) });
class CheckoutDto extends createZodDto(CheckoutSchema) {}

/** US-075: the offer for this space's plan, and the checkout that can only confirm it. Owner only. */
@Controller('spaces/:id/subscription')
export class SubscriptionController {
  constructor(private readonly checkout: CheckoutService) {}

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
