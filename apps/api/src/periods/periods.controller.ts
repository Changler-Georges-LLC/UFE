import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { RolloverService, RolloverView } from './rollover.service';
import { MonthSummary, SummaryService } from './summary.service';

const MonthQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() });
class MonthQueryDto extends createZodDto(MonthQuery) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });

/** E10: periods — what a month opens with and carries forward. */
@Controller('spaces/:id/periods')
export class PeriodsController {
  constructor(
    private readonly rollover: RolloverService,
    private readonly summaries: SummaryService,
  ) {}

  /** US-052 / FR-105: GET /v1/spaces/:id/periods/rollover?month=YYYY-MM — the current month by default. */
  @Get('rollover')
  async carry(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() q: MonthQueryDto): Promise<{ rollover: RolloverView }> {
    return { rollover: await this.rollover.rollover(auth.user.id, spaceId, q.month) };
  }

  /** US-053 / FR-106: GET /v1/spaces/:id/periods/summary?month=YYYY-MM — on any day of the month. */
  @Get('summary')
  async summary(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() q: MonthQueryDto): Promise<{ summary: MonthSummary }> {
    return { summary: await this.summaries.summary(auth.user.id, spaceId, q.month) };
  }
}
