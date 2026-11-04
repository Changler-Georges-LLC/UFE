import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { DEDUCTION_TYPES } from '../db/schema';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { PayslipsService, PayslipView, PayslipYear } from './payslips.service';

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
  depositAccountId: z.uuid(),
  categoryAccountId: z.uuid().optional(),
});
export class PayslipDto extends createZodDto(PayslipSchema) {}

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

  @Get(':payslipId')
  async get(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('payslipId', new ParseUUIDPipe({ version: '4' })) payslipId: string,
  ): Promise<{ payslip: PayslipView }> {
    return { payslip: await this.payslips.get(auth.user.id, spaceId, payslipId) };
  }
}
