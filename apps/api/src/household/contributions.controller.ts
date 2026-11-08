import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { ContributionMonth, ContributionsService, ContributionView } from './contributions.service';
import { Requires } from '../commercial/requires';

export const ContributionSchema = z.object({
  memberUserId: z.uuid().optional(),
  toAccountId: z.uuid(),
  fromAccountId: z.uuid().optional(),
  amountMinor: AmountMinor,
  contributedOn: z.iso.date().optional(),
  note: z.string().trim().min(1).max(200).optional(),
});
export class ContributionDto extends createZodDto(ContributionSchema) {}

export const MonthQuerySchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() });
export class MonthQueryDto extends createZodDto(MonthQuerySchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });

/** US-036: what members put into the household — never its income. */
@Requires('household')
@Controller('spaces/:id/contributions')
export class ContributionsController {
  constructor(private readonly contributions: ContributionsService) {}

  @Get()
  async month(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() query: MonthQueryDto): Promise<ContributionMonth> {
    return this.contributions.month(auth.user.id, spaceId, query.month);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async contribute(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ContributionDto,
  ): Promise<{ contribution: ContributionView }> {
    return { contribution: await this.contributions.contribute(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }
}
