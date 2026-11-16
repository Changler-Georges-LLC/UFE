import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { RATE_PATTERN } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { ConsolidationReport, ConsolidationService, GroupView } from './consolidation.service';

const Rate = z.string().regex(RATE_PATTERN);
const Source = z.string().trim().min(1).max(160);

export const ConsolidationSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    presentationCurrency: z.string().regex(/^[A-Z]{3}$/),
    members: z.array(z.object({ spaceId: z.uuid(), rate: Rate, rateSource: Source }).strict()).min(2).max(20),
  })
  .strict();
export class ConsolidationDto extends createZodDto(ConsolidationSchema) {}
export const MemberRateSchema = z.object({ rate: Rate, rateSource: Source }).strict();
export class MemberRateDto extends createZodDto(MemberRateSchema) {}
export const EliminationSchema = z
  .object({
    description: z.string().trim().min(1).max(160),
    effectiveOn: z.iso.date(),
    lines: z
      .array(z.object({ entityId: z.uuid(), accountId: z.uuid(), direction: z.enum(['debit', 'credit']), amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/) }).strict())
      .min(2)
      .max(20),
  })
  .strict();
export class EliminationDto extends createZodDto(EliminationSchema) {}

const Uuid = new ParseUUIDPipe({ version: '4' });
const Day = z.iso.date();

/** E28 / US-124: the person's consolidations of the businesses they may read — reports, never a ledger. */
@Controller('me/consolidations')
export class ConsolidationController {
  constructor(private readonly consolidation: ConsolidationService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession): Promise<{ consolidations: GroupView[] }> {
    return { consolidations: await this.consolidation.list(auth.user.id) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(@CurrentSession() auth: ActiveSession, @Body() body: ConsolidationDto): Promise<{ consolidation: GroupView }> {
    return { consolidation: await this.consolidation.create(auth.user, body) };
  }

  /** FR-290: a business's rate and its source. */
  @Put(':groupId/members/:spaceId')
  @HttpCode(HttpStatus.OK)
  async rate(
    @CurrentSession() auth: ActiveSession,
    @Param('groupId', Uuid) groupId: string,
    @Param('spaceId', Uuid) spaceId: string,
    @Body() body: MemberRateDto,
  ): Promise<{ consolidation: GroupView }> {
    return { consolidation: await this.consolidation.setRate(auth.user, groupId, spaceId, body) };
  }

  /** FR-289: an intercompany elimination — a report adjustment, never posted. */
  @Post(':groupId/eliminations')
  @HttpCode(HttpStatus.CREATED)
  async eliminate(@CurrentSession() auth: ActiveSession, @Param('groupId', Uuid) groupId: string, @Body() body: EliminationDto): Promise<{ consolidation: GroupView }> {
    return { consolidation: await this.consolidation.eliminate(auth.user, groupId, body) };
  }

  /** FR-288, AC-28.4: the whole, worked out now, each figure opening into its businesses and eliminations. */
  @Get(':groupId/report')
  async report(@CurrentSession() auth: ActiveSession, @Param('groupId', Uuid) groupId: string, @Query('from') from?: string, @Query('to') to?: string): Promise<ConsolidationReport> {
    if (!from || !to || !Day.safeParse(from).success || !Day.safeParse(to).success || from > to) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'period_invalid', 'Give a period: from and to, as dates, from not after to.');
    }
    return this.consolidation.report(auth.user.id, groupId, from, to);
  }
}
