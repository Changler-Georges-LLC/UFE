import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { AdvancesService, MemberBalance } from './advances.service';
import { Requires } from '../commercial/requires';

export const AdvanceSchema = z.object({
  categoryAccountId: z.uuid(),
  amountMinor: AmountMinor,
  description: z.string().trim().min(1).max(120),
  paidOn: z.iso.date().optional(),
});
export class AdvanceDto extends createZodDto(AdvanceSchema) {}

export const ReimburseSchema = z.object({
  fromAccountId: z.uuid(),
  amountMinor: AmountMinor.optional(),
  settledOn: z.iso.date().optional(),
});
export class ReimburseDto extends createZodDto(ReimburseSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const Uuid = new ParseUUIDPipe({ version: '4' });

/** US-035: household bills paid by a member, and the household paying them back. */
@Requires('household')
@Controller('spaces/:id/member-advances')
export class AdvancesController {
  constructor(private readonly advances: AdvancesService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ members: MemberBalance[] }> {
    return { members: await this.advances.list(auth.user.id, spaceId) };
  }

  /** I paid a household bill with my own money. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async advance(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: AdvanceDto,
  ): Promise<{ member: MemberBalance }> {
    return { member: await this.advances.advance(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** The household pays a member back. */
  @Post(':memberId/reimburse')
  @HttpCode(HttpStatus.CREATED)
  async reimburse(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('memberId', Uuid) memberId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ReimburseDto,
  ): Promise<{ member: MemberBalance }> {
    return { member: await this.advances.reimburse(auth.user, spaceId, memberId, requireIdempotencyKey(key), body) };
  }
}
