import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { DebtsService, DebtView, PayoffPlan, RepaymentView } from './debts.service';

/** A part of a payment may be zero (an interest-free month); whole minor units as a string. */
const PartMinor = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);

export const DebtSchema = z.object({
  lender: z.string().trim().min(1).max(120),
  principalMinor: AmountMinor,
  balanceMinor: AmountMinor.optional(),
  annualRateBps: z.number().int().min(0).max(100_000),
  feesMinor: PartMinor.optional(),
  termMonths: z.number().int().min(1).max(600).optional(),
  minimumPaymentMinor: AmountMinor.optional(),
  paymentDay: z.number().int().min(1).max(31).optional(),
  startsOn: z.iso.date(),
  receivedIntoAccountId: z.uuid().optional(),
  note: z.string().trim().min(1).max(200).optional(),
});
export class DebtDto extends createZodDto(DebtSchema) {}

export const RepaymentSchema = z.object({
  paymentAccountId: z.uuid(),
  totalMinor: AmountMinor,
  principalMinor: PartMinor.optional(),
  interestMinor: PartMinor.optional(),
  feeMinor: PartMinor.optional(),
  paidOn: z.iso.date().optional(),
});
export class RepaymentDto extends createZodDto(RepaymentSchema) {}

const PlanQuery = z.object({ monthlyBudgetMinor: AmountMinor.optional() });
const SpaceId = new ParseUUIDPipe({ version: '4' });
const DebtId = new ParseUUIDPipe({ version: '4' });

/** US-024: debts with their rate, and repayments split into principal and interest. */
@Controller('spaces/:id/debts')
export class DebtsController {
  constructor(private readonly debts: DebtsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: DebtDto,
  ): Promise<{ debt: DebtView }> {
    return { debt: await this.debts.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ debts: DebtView[] }> {
    return { debts: await this.debts.list(auth.user.id, spaceId) };
  }

  /** GET /v1/spaces/:id/debts/plan?monthlyBudgetMinor= — US-025: payoff strategies compared (a projection). */
  @Get('plan')
  async plan(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<PayoffPlan> {
    const parsed = PlanQuery.safeParse(query);
    if (!parsed.success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad monthly budget.', parsed.error.issues);
    return this.debts.plan(auth.user.id, spaceId, parsed.data.monthlyBudgetMinor);
  }

  @Get(':debtId')
  async get(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('debtId', DebtId) debtId: string,
  ): Promise<{ debt: DebtView }> {
    return { debt: await this.debts.get(auth.user.id, spaceId, debtId) };
  }

  /** FR-053: a repayment, split into principal and interest as separate lines. */
  @Post(':debtId/repayments')
  @HttpCode(HttpStatus.CREATED)
  async repay(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('debtId', DebtId) debtId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: RepaymentDto,
  ): Promise<{ repayment: RepaymentView }> {
    return { repayment: await this.debts.repay(auth.user, spaceId, requireIdempotencyKey(key), debtId, body) };
  }
}
