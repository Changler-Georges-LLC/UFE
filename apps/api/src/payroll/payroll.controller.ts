import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { PAY_FREQUENCIES } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { TaxId } from '../business/tax-id';
import { Requires } from '../commercial/requires';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { EmployeeView, PayrollCostSummary, PayrollRunView, PayrollService, PayslipDetail } from './payroll.service';

const EmployeeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  taxId: TaxId.optional(),
  startedOn: z.iso.date(),
  monthlySalaryMinor: AmountMinor,
  frequency: z.enum(PAY_FREQUENCIES),
});
class EmployeeDto extends createZodDto(EmployeeSchema) {}
const TermsSchema = z.object({ effectiveFrom: z.iso.date(), monthlySalaryMinor: AmountMinor, frequency: z.enum(PAY_FREQUENCIES) });
class TermsDto extends createZodDto(TermsSchema) {}
const EndSchema = z.object({ endedOn: z.iso.date() });
class EndDto extends createZodDto(EndSchema) {}
const RunSchema = z.object({
  period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/),
  frequency: z.enum(PAY_FREQUENCIES),
  part: z.union([z.literal(1), z.literal(2)]).optional(),
  payDate: z.iso.date(),
});
class RunDto extends createZodDto(RunSchema) {}
const YearSchema = z.object({ year: z.coerce.number().int().min(2000).max(2100) });
class YearDto extends createZodDto(YearSchema) {}
const Id = new ParseUUIDPipe({ version: '4' });

/** E20 / US-097: a business's employees and payroll runs. */
@Requires('business')
@Controller('spaces/:id')
export class PayrollController {
  constructor(private readonly payroll: PayrollService) {}

  @Get('employees')
  async employees(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string): Promise<{ employees: EmployeeView[] }> {
    return { employees: await this.payroll.employees(auth.user.id, spaceId) };
  }

  @Post('employees')
  @HttpCode(HttpStatus.CREATED)
  async addEmployee(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Headers('idempotency-key') key: string | undefined, @Body() body: EmployeeDto): Promise<{ employee: EmployeeView }> {
    return { employee: await this.payroll.addEmployee(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** FR-217: new terms from a date; the old ones stay. */
  @Post('employees/:employeeId/terms')
  @HttpCode(HttpStatus.CREATED)
  async terms(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('employeeId', Id) employeeId: string, @Body() body: TermsDto): Promise<{ employee: EmployeeView }> {
    return { employee: await this.payroll.changeTerms(auth.user, spaceId, employeeId, body) };
  }

  @Post('employees/:employeeId/end')
  @HttpCode(HttpStatus.OK)
  async end(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('employeeId', Id) employeeId: string, @Body() body: EndDto): Promise<{ employee: EmployeeView }> {
    return { employee: await this.payroll.endEmployee(auth.user, spaceId, employeeId, body.endedOn) };
  }

  /** US-099 / FR-212: the year's payroll — what employees took home and, apart from it, what it cost. */
  @Get('payroll-cost')
  async cost(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Query() q: YearDto): Promise<{ cost: PayrollCostSummary }> {
    return { cost: await this.payroll.costSummary(auth.user.id, spaceId, q.year) };
  }

  @Get('payroll-runs')
  async runs(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string): Promise<{ runs: PayrollRunView[] }> {
    return { runs: await this.payroll.runs(auth.user.id, spaceId) };
  }

  @Post('payroll-runs')
  @HttpCode(HttpStatus.CREATED)
  async createRun(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Headers('idempotency-key') key: string | undefined, @Body() body: RunDto): Promise<{ run: PayrollRunView }> {
    return { run: await this.payroll.createRun(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get('payroll-runs/:runId')
  async run(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('runId', Id) runId: string): Promise<{ run: PayrollRunView }> {
    return { run: await this.payroll.getRun(auth.user.id, spaceId, runId) };
  }

  @Post('payroll-runs/:runId/finalise')
  @HttpCode(HttpStatus.OK)
  async finalise(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('runId', Id) runId: string): Promise<{ run: PayrollRunView }> {
    return { run: await this.payroll.finalise(auth.user, spaceId, runId) };
  }

  /** US-098 / FR-211: one payslip — the versions that produced it, and the ones that apply today. */
  @Get('payroll-payslips/:payslipId')
  async payslip(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('payslipId', Id) payslipId: string): Promise<{ payslip: PayslipDetail }> {
    return { payslip: await this.payroll.payslip(auth.user.id, spaceId, payslipId) };
  }

  /** FR-210 / AC-20.1: work it out again under today's versions — a linked record; the original stays. */
  @Post('payroll-payslips/:payslipId/recompute')
  @HttpCode(HttpStatus.OK)
  async recompute(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('payslipId', Id) payslipId: string): Promise<{ payslip: PayslipDetail }> {
    return { payslip: await this.payroll.recompute(auth.user, spaceId, payslipId) };
  }

  @Post('payroll-runs/:runId/discard')
  @HttpCode(HttpStatus.NO_CONTENT)
  async discard(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('runId', Id) runId: string): Promise<void> {
    await this.payroll.discard(auth.user, spaceId, runId);
  }
}
