import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { LANDED_COST_BASES } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { Requires } from '../commercial/requires';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { LandedCostService, LandedCostView, PurchaseView } from './landed-cost.service';

export const LandedCostSchema = z
  .object({
    landedOn: z.iso.date(),
    reference: z.string().trim().min(1).max(80).optional(),
    basis: z.enum(LANDED_COST_BASES),
    purchaseIds: z.array(z.uuid()).min(1).max(100),
    charges: z
      .array(z.object({ description: z.string().trim().min(1).max(120), amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/), moneyAccountId: z.uuid() }).strict())
      .min(1)
      .max(20),
  })
  .strict();
export class LandedCostDto extends createZodDto(LandedCostSchema) {}

const Uuid = new ParseUUIDPipe({ version: '4' });

/** E28 / US-123: freight, duty and insurance in the cost of the goods they brought in. */
@Requires('business')
@Controller('spaces/:id/landed-costs')
export class LandedCostController {
  constructor(private readonly landed: LandedCostService) {}

  @Get()
  async view(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string): Promise<{ purchases: PurchaseView[]; landedCosts: LandedCostView[] }> {
    return this.landed.view(auth.user.id, spaceId);
  }

  /** FR-284, AC-28.2: the charges spread by the stated basis, summing exactly to their total. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Uuid) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: LandedCostDto,
  ): Promise<{ landedCost: LandedCostView }> {
    return { landedCost: await this.landed.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }
}
