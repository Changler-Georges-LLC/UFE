import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AGREEMENT_DIRECTIONS } from '../db/schema';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { AgreementView, InformalService } from './informal.service';

export const AgreementSchema = z.object({
  direction: z.enum(AGREEMENT_DIRECTIONS),
  counterparty: z.string().trim().min(1).max(120),
  amountMinor: AmountMinor,
  startedOn: z.iso.date(),
  promisedOn: z.iso.date(),
  origin: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('money'), accountId: z.uuid() }),
    z.object({ kind: z.literal('opening') }),
    z.object({ kind: z.literal('expense'), categoryAccountId: z.uuid() }),
  ]),
  note: z.string().trim().min(1).max(200).optional(),
});
export class AgreementDto extends createZodDto(AgreementSchema) {}

export const SettleSchema = z.object({ moneyAccountId: z.uuid(), amountMinor: AmountMinor.optional(), settledOn: z.iso.date().optional() });
export class SettleDto extends createZodDto(SettleSchema) {}

export const PromiseSchema = z.object({ promisedOn: z.iso.date() });
export class PromiseDto extends createZodDto(PromiseSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const AgreementId = new ParseUUIDPipe({ version: '4' });

/** US-026: money between people — what you owe someone and what someone owes you. */
@Controller('spaces/:id/informal')
export class InformalController {
  constructor(private readonly informal: InformalService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: AgreementDto,
  ): Promise<{ agreement: AgreementView }> {
    return { agreement: await this.informal.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ agreements: AgreementView[] }> {
    return { agreements: await this.informal.list(auth.user.id, spaceId) };
  }

  /** Paid back, in part or in full, through one of your money accounts. */
  @Post(':agreementId/settle')
  @HttpCode(HttpStatus.OK)
  async settle(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('agreementId', AgreementId) agreementId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: SettleDto,
  ): Promise<{ agreement: AgreementView }> {
    return { agreement: await this.informal.settle(auth.user, spaceId, requireIdempotencyKey(key), agreementId, body) };
  }

  /** A new promise date; the agreement counts how often it moved. */
  @Post(':agreementId/promise')
  @HttpCode(HttpStatus.OK)
  async repromise(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('agreementId', AgreementId) agreementId: string,
    @Body() body: PromiseDto,
  ): Promise<{ agreement: AgreementView }> {
    return { agreement: await this.informal.repromise(auth.user, spaceId, agreementId, body.promisedOn) };
  }
}
