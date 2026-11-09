import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ACCRUAL_KINDS } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { Requires } from '../commercial/requires';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { AccrualsService, AccrualsView, AccrualView, ReleaseResult } from './accruals.service';

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export const AccrualSchema = z
  .object({
    kind: z.enum(ACCRUAL_KINDS),
    description: z.string().trim().min(1).max(160),
    amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/),
    counterAccountId: z.uuid(),
    moneyAccountId: z.uuid().optional(),
    recognizedOn: z.iso.date(),
    firstMonth: Month,
    months: z.number().int().min(1).max(120),
  })
  .strict();
export class AccrualDto extends createZodDto(AccrualSchema) {}

export const ReleaseSchema = z.object({ through: Month }).strict();
export class ReleaseDto extends createZodDto(ReleaseSchema) {}

export const ReceiptSchema = z
  .object({
    receivedOn: z.iso.date(),
    actualMinor: z.string().regex(/^(0|[1-9][0-9]{0,15})$/),
    paymentAccountId: z.uuid().optional(),
  })
  .strict();
export class ReceiptDto extends createZodDto(ReceiptSchema) {}

export const ExplainSchema = z.object({ note: z.string().trim().min(5).max(500) }).strict();
export class ExplainDto extends createZodDto(ExplainSchema) {}

const Uuid = new ParseUUIDPipe({ version: '4' });

/** E27 / US-119: accruals, prepayments and deferred income, released by schedule; an accrual settled by its bill. */
@Requires('business')
@Controller('spaces/:id/accruals')
export class AccrualsController {
  constructor(private readonly accruals: AccrualsService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string): Promise<AccrualsView> {
    return this.accruals.list(auth.user.id, spaceId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Uuid) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: AccrualDto,
  ): Promise<{ item: AccrualView }> {
    return { item: await this.accruals.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** FR-275: every month not yet posted, through a month that has ended. */
  @Post('release')
  @HttpCode(HttpStatus.OK)
  async release(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Body() body: ReleaseDto): Promise<{ run: ReleaseResult }> {
    return { run: await this.accruals.release(auth.user, spaceId, body.through) };
  }

  /** FR-276: the bill came in — the accrual reversed, linked, and the actual posted. */
  @Post(':itemId/receipt')
  @HttpCode(HttpStatus.CREATED)
  async receipt(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Param('itemId', Uuid) itemId: string, @Body() body: ReceiptDto): Promise<{ item: AccrualView }> {
    return { item: await this.accruals.receipt(auth.user, spaceId, itemId, body) };
  }

  /** AC-27.6: a difference explained, in someone's words. */
  @Post(':itemId/explanation')
  @HttpCode(HttpStatus.CREATED)
  async explain(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Param('itemId', Uuid) itemId: string, @Body() body: ExplainDto): Promise<{ item: AccrualView }> {
    return { item: await this.accruals.explain(auth.user, spaceId, itemId, body.note) };
  }
}
