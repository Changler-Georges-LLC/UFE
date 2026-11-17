import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { PAY_FREQUENCIES } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { DEDUCTION_TYPES, INCOME_CADENCES } from '../db/schema';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { ExpectedIncomeService, ExpectedItem, IncomeOutlook, IncomeRuleView } from './expected.service';
import { IncomeMonths, IncomeRecordView, IncomeService } from './income.service';
import { ChristmasEstimate, DeductionSuggestion, PayslipsService, PayslipView, PayslipYear } from './payslips.service';

export const PayslipSchema = z.object({
  employer: z.string().trim().min(1).max(120),
  payDate: z.iso.date(),
  grossMinor: AmountMinor,
  deductions: z
    .array(
      z.object({
        type: z.enum(DEDUCTION_TYPES),
        name: z.string().trim().min(1).max(80),
        amountMinor: AmountMinor,
      }),
    )
    .max(20),
  kind: z.enum(['salary', 'christmas_salary']).optional(),
  depositAccountId: z.uuid(),
  categoryAccountId: z.uuid().optional(),
});
export class PayslipDto extends createZodDto(PayslipSchema) {}

export const IncomeSchema = z.object({
  source: z.string().trim().min(1).max(120),
  receivedOn: z.iso.date(),
  amountMinor: AmountMinor,
  depositAccountId: z.uuid(),
  categoryAccountId: z.uuid().optional(),
  nonRecurring: z.boolean().optional(),
  note: z.string().trim().min(1).max(200).optional(),
});
export class IncomeDto extends createZodDto(IncomeSchema) {}

const ListQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
const MonthsQuery = z.object({
  months: z.coerce.number().int().min(3).max(36).default(12),
  // FR-048: one-off income stays out of the comparison unless asked for.
  include: z.enum(['non_recurring']).optional(),
});

const SuggestQuery = z.object({
  grossMinor: AmountMinor,
  payDate: z.iso.date(),
  frequency: z.enum(PAY_FREQUENCIES).default('monthly'),
});
const YearQuery = z.object({ year: z.coerce.number().int().min(1900).max(2200).optional() });
const SpaceId = new ParseUUIDPipe({ version: '4' });

@Controller('spaces/:id/payslips')
export class IncomeController {
  constructor(private readonly payslips: PayslipsService) {}

  /** POST /v1/spaces/:id/payslips — US-017: gross, typed deductions, net worked out from them. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async record(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: PayslipDto,
  ): Promise<{ payslip: PayslipView }> {
    return { payslip: await this.payslips.record(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** GET /v1/spaces/:id/payslips?year= — the year's payslips with what they add up to. */
  @Get()
  async year(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<PayslipYear> {
    const parsed = YearQuery.safeParse(query);
    if (!parsed.success) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Unknown year.', parsed.error.issues);
    }
    return this.payslips.year(auth.user.id, spaceId, parsed.data.year);
  }

  /** GET /v1/spaces/:id/payslips/christmas?year= — the Regalía the year's recorded salary earns. */
  @Get('christmas')
  async christmas(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() query: Record<string, string>): Promise<{ christmas: ChristmasEstimate }> {
    const parsed = z.object({ year: z.coerce.number().int().min(2000).max(2100) }).safeParse(query);
    if (!parsed.success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Which year.', parsed.error.issues);
    return { christmas: await this.payslips.christmas(auth.user.id, spaceId, parsed.data.year) };
  }

  /** GET /v1/spaces/:id/payslips/suggestion?grossMinor=&payDate=&frequency= — SFS, AFP and ISR from the rule sets. */
  @Get('suggestion')
  async suggestion(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<{ suggestion: DeductionSuggestion }> {
    const parsed = SuggestQuery.safeParse(query);
    if (!parsed.success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'A gross amount, a pay date and a frequency.', parsed.error.issues);
    return { suggestion: await this.payslips.suggest(auth.user.id, spaceId, parsed.data) };
  }

  @Get(':payslipId')
  async get(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('payslipId', new ParseUUIDPipe({ version: '4' })) payslipId: string,
  ): Promise<{ payslip: PayslipView }> {
    return { payslip: await this.payslips.get(auth.user.id, spaceId, payslipId) };
  }
}

@Controller('spaces/:id/income')
export class IncomeRecordsController {
  constructor(private readonly income: IncomeService) {}

  /** POST /v1/spaces/:id/income — US-018: income from any source, one-off or not. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async record(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: IncomeDto,
  ): Promise<{ income: IncomeRecordView }> {
    return { income: await this.income.record(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get()
  async list(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<{ income: IncomeRecordView[] }> {
    const parsed = ListQuery.safeParse(query);
    if (!parsed.success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad limit.', parsed.error.issues);
    return { income: await this.income.list(auth.user.id, spaceId, parsed.data.limit) };
  }

  /** GET /v1/spaces/:id/income/months?months=12&include=non_recurring — this month against a typical one. */
  @Get('months')
  async months(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<IncomeMonths> {
    const parsed = MonthsQuery.safeParse(query);
    if (!parsed.success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad months query.', parsed.error.issues);
    return this.income.months(auth.user.id, spaceId, parsed.data.months, parsed.data.include === 'non_recurring');
  }
}

export const ExpectedSchema = z.object({
  source: z.string().trim().min(1).max(120),
  dueOn: z.iso.date(),
  amountMinor: AmountMinor,
  categoryAccountId: z.uuid().optional(),
});
export class ExpectedDto extends createZodDto(ExpectedSchema) {}

export const RuleSchema = z.object({
  source: z.string().trim().min(1).max(120),
  amountMinor: AmountMinor,
  cadence: z.enum(INCOME_CADENCES),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
  startsOn: z.iso.date(),
  categoryAccountId: z.uuid().optional(),
});
export class RuleDto extends createZodDto(RuleSchema) {}

export const ReceiveSchema = z.object({
  depositAccountId: z.uuid(),
  receivedOn: z.iso.date().optional(),
  amountMinor: AmountMinor.optional(),
});
export class ReceiveDto extends createZodDto(ReceiveSchema) {}

export const SkipSchema = z.object({ reason: z.string().trim().min(1).max(200) });
export class SkipDto extends createZodDto(SkipSchema) {}

export const StopSchema = z.object({ endsOn: z.iso.date().optional() });
export class StopDto extends createZodDto(StopSchema) {}

const OutlookQuery = z.object({ days: z.coerce.number().int().min(7).max(365).default(60) });
const DueOn = z.iso.date();
const RuleId = new ParseUUIDPipe({ version: '4' });

function dueOn(value: string): string {
  if (!DueOn.safeParse(value).success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad date.');
  return value;
}

/** US-019: expected income — marked as expected, never spendable, received or skipped when it resolves. */
@Controller('spaces/:id')
export class ExpectedIncomeController {
  constructor(private readonly expected: ExpectedIncomeService) {}

  @Post('expected-income')
  @HttpCode(HttpStatus.CREATED)
  async expect(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ExpectedDto,
  ): Promise<{ expected: ExpectedItem }> {
    return { expected: await this.expected.expect(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** GET /v1/spaces/:id/expected-income?days=60 — upcoming, missed (findings), recently settled, rules. */
  @Get('expected-income')
  async outlook(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<IncomeOutlook> {
    const parsed = OutlookQuery.safeParse(query);
    if (!parsed.success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad days.', parsed.error.issues);
    return this.expected.outlook(auth.user.id, spaceId, parsed.data.days);
  }

  @Post('expected-income/:expectedId/receive')
  @HttpCode(HttpStatus.OK)
  async receiveOne(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('expectedId', RuleId) expectedId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ReceiveDto,
  ): Promise<{ expected: ExpectedItem }> {
    return { expected: await this.expected.receive(auth.user, spaceId, requireIdempotencyKey(key), { expectedId }, body) };
  }

  @Post('expected-income/:expectedId/skip')
  @HttpCode(HttpStatus.OK)
  async skipOne(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('expectedId', RuleId) expectedId: string,
    @Body() body: SkipDto,
  ): Promise<{ expected: ExpectedItem }> {
    return { expected: await this.expected.skip(auth.user, spaceId, { expectedId }, body.reason) };
  }

  @Post('income-rules')
  @HttpCode(HttpStatus.CREATED)
  async createRule(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: RuleDto,
  ): Promise<{ rule: IncomeRuleView }> {
    return { rule: await this.expected.createRule(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Post('income-rules/:ruleId/stop')
  @HttpCode(HttpStatus.OK)
  async stopRule(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('ruleId', RuleId) ruleId: string,
    @Body() body: StopDto,
  ): Promise<{ rule: IncomeRuleView }> {
    return { rule: await this.expected.stopRule(auth.user, spaceId, ruleId, body.endsOn) };
  }

  @Post('income-rules/:ruleId/instances/:dueOn/receive')
  @HttpCode(HttpStatus.OK)
  async receiveInstance(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('ruleId', RuleId) ruleId: string,
    @Param('dueOn') due: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ReceiveDto,
  ): Promise<{ expected: ExpectedItem }> {
    return {
      expected: await this.expected.receive(auth.user, spaceId, requireIdempotencyKey(key), { ruleId, dueOn: dueOn(due) }, body),
    };
  }

  @Post('income-rules/:ruleId/instances/:dueOn/skip')
  @HttpCode(HttpStatus.OK)
  async skipInstance(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('ruleId', RuleId) ruleId: string,
    @Param('dueOn') due: string,
    @Body() body: SkipDto,
  ): Promise<{ expected: ExpectedItem }> {
    return { expected: await this.expected.skip(auth.user, spaceId, { ruleId, dueOn: dueOn(due) }, body.reason) };
  }
}
