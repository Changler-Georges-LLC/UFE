import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { ChangeView, CloseChecklist, CloseService, CloseView, StatementsView } from './close.service';
import { RolloverService, RolloverView } from './rollover.service';
import { MonthSummary, SummaryService } from './summary.service';
import { YearReview, YearReviewService } from './year-review.service';
import { Requires } from '../commercial/requires';

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const MonthQuery = z.object({ month: Month.optional() });
class MonthQueryDto extends createZodDto(MonthQuery) {}
const CloseSchema = z.object({ month: Month });
class CloseDto extends createZodDto(CloseSchema) {}
const ReopenSchema = z.object({ reason: z.string().trim().min(10).max(500) });
class ReopenDto extends createZodDto(ReopenSchema) {}
const AsOfQuery = z.object({ asOf: z.iso.date().optional() });
class AsOfQueryDto extends createZodDto(AsOfQuery) {}
const FiscalYearSchema = z.object({ startMonth: z.number().int().min(1).max(12) });
class FiscalYearDto extends createZodDto(FiscalYearSchema) {}
const RequiredMonth = z.object({ month: Month });
class RequiredMonthDto extends createZodDto(RequiredMonth) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });

/** E10: periods — what a month opens with and carries forward. */
@Controller('spaces/:id/periods')
export class PeriodsController {
  constructor(
    private readonly rollover: RolloverService,
    private readonly summaries: SummaryService,
    private readonly closing: CloseService,
    private readonly years: YearReviewService,
  ) {}

  /** US-057 / FR-113: GET /v1/spaces/:id/periods/year?asOf= — the fiscal year so far. */
  @Get('year')
  async year(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() q: AsOfQueryDto): Promise<{ review: YearReview }> {
    return { review: await this.years.review(auth.user.id, spaceId, q.asOf) };
  }

  @Put('fiscal-year')
  async fiscalYear(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: FiscalYearDto): Promise<{ fiscalYearStartMonth: number }> {
    return this.years.setFiscalYear(auth.user.id, spaceId, body.startMonth);
  }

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

  /** US-054 / FR-108, AC-10.2: what stands between a month and its close, each blocker named. */
  @Get('close')
  async checklist(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() q: MonthQueryDto): Promise<{ checklist: CloseChecklist }> {
    return { checklist: await this.closing.checklist(auth.user.id, spaceId, q.month) };
  }

  @Get('closes')
  async closes(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ closes: CloseView[] }> {
    return { closes: await this.closing.closes(auth.user.id, spaceId) };
  }

  /** FR-109: snapshot the statements and lock the month. */
  @Requires('business')
  @Post('closes')
  @HttpCode(HttpStatus.CREATED)
  async close(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CloseDto,
  ): Promise<{ close: CloseView }> {
    return { close: await this.closing.close(auth.user, spaceId, requireIdempotencyKey(key), body.month) };
  }

  /** AC-10.9: a closed month's snapshot, or an unclosed month's statements labelled as such. */
  @Get('statements')
  async statements(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() q: RequiredMonthDto): Promise<StatementsView> {
    return this.closing.statements(auth.user.id, spaceId, q.month);
  }

  /** US-055 / FR-110: owner only, with a reason; the original snapshot stays as it was. */
  @Requires('business')
  @Post('closes/:closeId/reopen')
  @HttpCode(HttpStatus.OK)
  async reopen(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('closeId', SpaceId) closeId: string,
    @Body() body: ReopenDto,
  ): Promise<{ close: CloseView }> {
    return { close: await this.closing.reopen(auth.user, spaceId, closeId, body.reason) };
  }

  /** US-056 / FR-111: what changed since this close, each correction naming the entry it corrects. */
  @Get('closes/:closeId/changes')
  async changes(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('closeId', SpaceId) closeId: string,
  ): Promise<{ changes: ChangeView[] }> {
    return { changes: await this.closing.changes(auth.user.id, spaceId, closeId) };
  }

  @Get('closes/:closeId/snapshot')
  async snapshot(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('closeId', SpaceId) closeId: string,
  ): Promise<{ statements: string; statementsHash: string }> {
    return this.closing.snapshot(auth.user.id, spaceId, closeId);
  }
}
