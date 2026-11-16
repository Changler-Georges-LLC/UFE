import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { MemberShareBalance, SharesService, ShareView } from './shares.service';
import { Requires } from '../commercial/requires';

export const SharesSchema = z.object({
  shares: z
    .array(z.object({ memberUserId: z.uuid(), shareBps: z.number().int().min(1).max(10000) }))
    .min(1)
    .max(20),
});
export class SharesDto extends createZodDto(SharesSchema) {}

export const ShareSettleSchema = z.object({
  toAccountId: z.uuid(),
  amountMinor: AmountMinor.optional(),
  settledOn: z.iso.date().optional(),
});
export class ShareSettleDto extends createZodDto(ShareSettleSchema) {}

export const WindowSchema = z.object({ windowDays: z.number().int().min(0).max(14) });
export class WindowDto extends createZodDto(WindowSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const Uuid = new ParseUUIDPipe({ version: '4' });

/** US-039: who shares a household bill, and members paying their shares in. */
@Requires('household')
@Controller('spaces/:id')
export class SharesController {
  constructor(private readonly shares: SharesService) {}

  /** AC-07.6: e.g. 60/40 — basis points that add up to 10000. */
  @Put('obligations/:obligationId/shares')
  async set(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('obligationId', Uuid) obligationId: string,
    @Body() body: SharesDto,
  ): Promise<{ shares: ShareView[] }> {
    return { shares: await this.shares.setShares(auth.user, spaceId, obligationId, body.shares) };
  }

  /** FR-077: the household's window for recognising the same bill recorded twice (0 turns it off). */
  @Get('shared-bills/settings')
  async window(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ windowDays: number }> {
    return this.shares.window(auth.user.id, spaceId);
  }

  @Put('shared-bills/settings')
  async setWindow(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: WindowDto): Promise<{ windowDays: number }> {
    return this.shares.setWindow(auth.user, spaceId, body.windowDays);
  }

  @Get('member-shares')
  async balances(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ members: MemberShareBalance[] }> {
    return { members: await this.shares.balances(auth.user.id, spaceId) };
  }

  @Post('member-shares/:memberId/settle')
  @HttpCode(HttpStatus.CREATED)
  async settle(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('memberId', Uuid) memberId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ShareSettleDto,
  ): Promise<{ member: MemberShareBalance }> {
    return { member: await this.shares.settle(auth.user, spaceId, memberId, requireIdempotencyKey(key), body) };
  }
}
