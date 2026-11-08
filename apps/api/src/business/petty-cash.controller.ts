import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { FundView, PettyCashMovementView, PettyCashService } from './petty-cash.service';
import { Requires } from '../commercial/requires';

const Text = (max: number) => z.string().trim().min(1).max(max);
const Positive = z.string().regex(/^[1-9][0-9]{0,15}$/);

export const FundSchema = z.object({
  name: Text(80),
  floatMinor: Positive,
  fromAccountId: z.uuid(),
  establishedOn: z.iso.date().optional(),
});
export class FundDto extends createZodDto(FundSchema) {}

export const DisbursementSchema = z.object({
  amountMinor: Positive,
  expenseAccountId: z.uuid(),
  description: Text(120),
  paidOn: z.iso.date().optional(),
});
export class DisbursementDto extends createZodDto(DisbursementSchema) {}

export const TopUpSchema = z.object({
  fromAccountId: z.uuid(),
  amountMinor: Positive.optional(),
  toppedUpOn: z.iso.date().optional(),
});
export class TopUpDto extends createZodDto(TopUpSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const Uuid = new ParseUUIDPipe({ version: '4' });

/** US-049 / FR-099: petty-cash funds — the float, what is paid from it, and its top-ups. Counts are cash counts. */
@Requires('business')
@Controller('spaces/:id/petty-cash')
export class PettyCashController {
  constructor(private readonly pettyCash: PettyCashService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ funds: FundView[] }> {
    return { funds: await this.pettyCash.list(auth.user.id, spaceId) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: FundDto,
  ): Promise<{ fund: FundView }> {
    return { fund: await this.pettyCash.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get(':fundId')
  async fund(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('fundId', Uuid) fundId: string,
  ): Promise<{ fund: FundView; movements: PettyCashMovementView[] }> {
    return this.pettyCash.fund(auth.user.id, spaceId, fundId);
  }

  /** A small expense paid from the box: Dr expense · Cr petty cash. */
  @Post(':fundId/disbursements')
  @HttpCode(HttpStatus.CREATED)
  async disburse(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('fundId', Uuid) fundId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: DisbursementDto,
  ): Promise<{ fund: FundView }> {
    return { fund: await this.pettyCash.disburse(auth.user, spaceId, fundId, requireIdempotencyKey(key), body) };
  }

  /** Money back into the box; by default what restores the float. */
  @Post(':fundId/top-ups')
  @HttpCode(HttpStatus.CREATED)
  async topUp(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('fundId', Uuid) fundId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: TopUpDto,
  ): Promise<{ fund: FundView }> {
    return { fund: await this.pettyCash.topUp(auth.user, spaceId, fundId, requireIdempotencyKey(key), body) };
  }
}
