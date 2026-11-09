import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { RATE_PATTERN, SUPPORTED_CURRENCIES } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { Requires } from '../commercial/requires';
import { FxService, FxView } from './fx.service';

export const FxPolicySchema = z
  .object({
    accountIds: z.array(z.uuid()).max(50),
    rateSource: z.string().trim().min(3).max(160),
    postingAccountId: z.uuid(),
  })
  .strict();
export class FxPolicyDto extends createZodDto(FxPolicySchema) {}

export const RevaluationSchema = z
  .object({
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    rates: z.partialRecord(z.enum(SUPPORTED_CURRENCIES), z.string().regex(RATE_PATTERN)),
  })
  .strict();
export class RevaluationDto extends createZodDto(RevaluationSchema) {}

const Uuid = new ParseUUIDPipe({ version: '4' });

/** E27 / US-120: foreign balances, the revaluation policy, and each month's revaluation. */
@Requires('business')
@Controller('spaces/:id/fx')
export class FxController {
  constructor(private readonly fx: FxService) {}

  @Get()
  async view(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string): Promise<FxView> {
    return this.fx.view(auth.user.id, spaceId);
  }

  /** FR-277: a new version of the policy. */
  @Post('policy')
  @HttpCode(HttpStatus.CREATED)
  async policy(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Body() body: FxPolicyDto): Promise<FxView> {
    return this.fx.setPolicy(auth.user, spaceId, body);
  }

  /** FR-278: one month's revaluation, one new entry per currency. */
  @Post('revaluations')
  @HttpCode(HttpStatus.CREATED)
  async revalue(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Body() body: RevaluationDto): Promise<FxView> {
    return this.fx.revalue(auth.user, spaceId, body.month, body.rates as Record<string, string>);
  }
}
