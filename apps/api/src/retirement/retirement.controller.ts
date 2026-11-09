import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { DEFAULT_ANNUAL_RETURN_BP, GAP_ANSWERS, PROJECTION_LIMITS, RETIREMENT_SOURCES } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { BalanceView, ContributionView, GapQuestion, Projection, RetirementService } from './retirement.service';

const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const positive = z.string().regex(/^[1-9]\d{0,14}$/);
const ContributionSchema = z
  .object({
    period,
    employer: z.string().trim().min(1).max(120),
    currency: z.enum(['DOP', 'USD']).default('DOP'),
    amountMinor: positive,
    salaryMinor: z.string().regex(/^\d{1,15}$/).nullable().default(null),
    source: z.enum(RETIREMENT_SOURCES),
    statementOn: day.nullable().default(null),
  })
  .strict();
class ContributionDto extends createZodDto(ContributionSchema) {}
const BalanceSchema = z
  .object({ fund: z.string().trim().min(1).max(120), asOf: day, currency: z.enum(['DOP', 'USD']).default('DOP'), balanceMinor: z.string().regex(/^\d{1,15}$/), source: z.enum(RETIREMENT_SOURCES), statementOn: day.nullable().default(null) })
  .strict();
class BalanceDto extends createZodDto(BalanceSchema) {}
const AnswerSchema = z.object({ from: period, to: period, answer: z.enum(GAP_ANSWERS), note: z.string().trim().max(500).nullable().default(null) }).strict();
class AnswerDto extends createZodDto(AnswerSchema) {}
/** FR-263: the assumptions are the request — bounded, and all of them returned with the figure. */
const ProjectionSchema = z.object({
  annualReturnBp: z.coerce.number().int().min(0).max(PROJECTION_LIMITS.maxAnnualReturnBp).default(DEFAULT_ANNUAL_RETURN_BP),
  years: z.coerce.number().int().min(1).max(PROJECTION_LIMITS.maxYears),
  monthlyContributionMinor: z.string().regex(/^\d{1,15}$/).optional(),
});
class ProjectionDto extends createZodDto(ProjectionSchema) {}
const uuid = new ParseUUIDPipe({ version: '4' });

/** E25 / US-115: contributions, fund balances, gaps and a projection — in the personal space. */
@Controller('spaces/:spaceId/retirement')
export class RetirementController {
  constructor(private readonly retirement: RetirementService) {}

  @Get()
  async overview(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string): Promise<{ contributions: ContributionView[]; balances: BalanceView[]; gaps: GapQuestion[] }> {
    return this.retirement.overview(auth.user.id, spaceId);
  }

  @Post('contributions')
  async contribute(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Body() body: ContributionDto): Promise<{ contributions: ContributionView[] }> {
    return { contributions: await this.retirement.addContribution(auth.user.id, spaceId, body) };
  }

  @Delete('contributions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async uncontribute(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('id', uuid) id: string): Promise<void> {
    await this.retirement.removeContribution(auth.user.id, spaceId, id);
  }

  @Post('balances')
  @HttpCode(HttpStatus.NO_CONTENT)
  async balance(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Body() body: BalanceDto): Promise<void> {
    await this.retirement.addBalance(auth.user.id, spaceId, body);
  }

  @Delete('balances/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unbalance(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('id', uuid) id: string): Promise<void> {
    await this.retirement.removeBalance(auth.user.id, spaceId, id);
  }

  @Put('gaps')
  async answer(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Body() body: AnswerDto): Promise<{ gaps: GapQuestion[] }> {
    return { gaps: await this.retirement.answer(auth.user.id, spaceId, body) };
  }

  @Get('projection')
  async project(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Query() q: ProjectionDto): Promise<{ projection: Projection }> {
    return { projection: await this.retirement.project(auth.user.id, spaceId, { annualReturnBp: q.annualReturnBp, years: q.years, monthlyContributionMinor: q.monthlyContributionMinor ?? null }) };
  }
}
