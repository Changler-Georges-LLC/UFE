import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { DueInstance } from './instances';
import { ObligationsOutlook, ObligationsService, ObligationView } from './obligations.service';

export const ObligationSchema = z.object({
  kind: z.enum(['one_off', 'recurring_bill', 'subscription', 'family_support']),
  payee: z.string().trim().min(1).max(120),
  amountMinor: AmountMinor,
  cadence: z.enum(['monthly', 'twice_monthly', 'biweekly', 'yearly']).optional(),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
  startsOn: z.iso.date(),
  categoryAccountId: z.uuid().optional(),
  note: z.string().trim().min(1).max(200).optional(),
  /** US-038: ISO 3166 alpha-2, e.g. US, ES, PR. */
  destinationCountry: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .optional(),
});
export class ObligationDto extends createZodDto(ObligationSchema) {}

export const PaySchema = z.object({
  paymentAccountId: z.uuid(),
  paidOn: z.iso.date().optional(),
  amountMinor: AmountMinor.optional(),
  /** For an instalment: how much of it reduces the debt; the rest is interest. */
  principalMinor: z.string().regex(/^(0|[1-9][0-9]{0,15})$/).optional(),
});
export class PayDto extends createZodDto(PaySchema) {}

export const MarkPaidSchema = z.object({ paidOn: z.iso.date().optional(), note: z.string().trim().min(1).max(200).optional() });
export class MarkPaidDto extends createZodDto(MarkPaidSchema) {}

export const SkipInstanceSchema = z.object({ reason: z.string().trim().min(1).max(200) });
export class SkipInstanceDto extends createZodDto(SkipInstanceSchema) {}

export const AmendSchema = z
  .object({ amountMinor: AmountMinor.optional(), dueOn: z.iso.date().optional() })
  .refine((v) => v.amountMinor !== undefined || v.dueOn !== undefined, { message: 'Change the amount, the date, or both.' });
export class AmendDto extends createZodDto(AmendSchema) {}

export const StopObligationSchema = z.object({ endsOn: z.iso.date().optional() });
export class StopObligationDto extends createZodDto(StopObligationSchema) {}

const OutlookQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });
const SpaceId = new ParseUUIDPipe({ version: '4' });
const ObligationId = new ParseUUIDPipe({ version: '4' });

function scheduled(value: string): string {
  if (!z.iso.date().safeParse(value).success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad date.');
  return value;
}

/** US-023: bills and subscriptions with their due dates. */
@Controller('spaces/:id/obligations')
export class ObligationsController {
  constructor(private readonly obligations: ObligationsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ObligationDto,
  ): Promise<{ obligation: ObligationView }> {
    return { obligation: await this.obligations.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** GET /v1/spaces/:id/obligations?days=30 — due soon, lapsed, recently settled, and every obligation. */
  @Get()
  async outlook(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<ObligationsOutlook> {
    const parsed = OutlookQuery.safeParse(query);
    if (!parsed.success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad days.', parsed.error.issues);
    return this.obligations.outlook(auth.user.id, spaceId, parsed.data.days);
  }

  @Get(':obligationId')
  async get(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('obligationId', ObligationId) obligationId: string,
  ): Promise<{ obligation: ObligationView }> {
    return { obligation: await this.obligations.get(auth.user.id, spaceId, obligationId) };
  }

  @Post(':obligationId/stop')
  @HttpCode(HttpStatus.OK)
  async stop(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('obligationId', ObligationId) obligationId: string,
    @Body() body: StopObligationDto,
  ): Promise<{ obligation: ObligationView }> {
    return { obligation: await this.obligations.stop(auth.user, spaceId, obligationId, body.endsOn) };
  }

  /** Pays an instance through UFE: a purchase is recorded and the instance settled in one commit. */
  @Post(':obligationId/instances/:dueOn/pay')
  @HttpCode(HttpStatus.OK)
  async pay(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('obligationId', ObligationId) obligationId: string,
    @Param('dueOn') dueOn: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: PayDto,
  ): Promise<{ instance: DueInstance }> {
    return { instance: await this.obligations.pay(auth.user, spaceId, requireIdempotencyKey(key), obligationId, scheduled(dueOn), body) };
  }

  /** FR-058: paid outside UFE — user-reported, and no payment entry is created. */
  @Post(':obligationId/instances/:dueOn/mark-paid')
  @HttpCode(HttpStatus.OK)
  async markPaid(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('obligationId', ObligationId) obligationId: string,
    @Param('dueOn') dueOn: string,
    @Body() body: MarkPaidDto,
  ): Promise<{ instance: DueInstance }> {
    return { instance: await this.obligations.markPaid(auth.user, spaceId, obligationId, scheduled(dueOn), body) };
  }

  @Post(':obligationId/instances/:dueOn/skip')
  @HttpCode(HttpStatus.OK)
  async skip(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('obligationId', ObligationId) obligationId: string,
    @Param('dueOn') dueOn: string,
    @Body() body: SkipInstanceDto,
  ): Promise<{ instance: DueInstance }> {
    return { instance: await this.obligations.skip(auth.user, spaceId, obligationId, scheduled(dueOn), body.reason) };
  }

  @Patch(':obligationId/instances/:dueOn')
  async amend(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('obligationId', ObligationId) obligationId: string,
    @Param('dueOn') dueOn: string,
    @Body() body: AmendDto,
  ): Promise<{ instance: DueInstance }> {
    return { instance: await this.obligations.amend(auth.user, spaceId, obligationId, scheduled(dueOn), body) };
  }
}
