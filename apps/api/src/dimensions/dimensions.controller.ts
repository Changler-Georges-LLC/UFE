import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { DIMENSION_KINDS } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { Requires } from '../commercial/requires';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { CommitmentView, DimensionsService, DimensionsView, ValueView } from './dimensions.service';

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const Minor = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);

export const ValueSchema = z.object({ kind: z.enum(DIMENSION_KINDS), name: z.string().trim().min(1).max(80) }).strict();
export class ValueDto extends createZodDto(ValueSchema) {}
export const ArchiveSchema = z.object({ archived: z.boolean() }).strict();
export class ArchiveDto extends createZodDto(ArchiveSchema) {}
export const DimensionBudgetSchema = z.object({ month: Month, expenseMinor: Minor, incomeMinor: Minor }).strict();
export class DimensionBudgetDto extends createZodDto(DimensionBudgetSchema) {}
export const TagSchema = z
  .object({ costCentreId: z.uuid().nullable().optional(), projectId: z.uuid().nullable().optional() })
  .strict()
  .refine((v) => v.costCentreId !== undefined || v.projectId !== undefined, { message: 'Set a cost centre, a project, or both.' });
export class TagDto extends createZodDto(TagSchema) {}
export const CommitmentSchema = z
  .object({
    description: z.string().trim().min(1).max(160),
    supplierId: z.uuid().optional(),
    amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/),
    expectedOn: z.iso.date(),
    costCentreId: z.uuid().optional(),
    projectId: z.uuid().optional(),
  })
  .strict();
export class CommitmentDto extends createZodDto(CommitmentSchema) {}
export const CloseCommitmentSchema = z
  .object({ outcome: z.enum(['billed', 'cancelled']), billId: z.uuid().optional(), note: z.string().trim().min(1).max(300).optional() })
  .strict();
export class CloseCommitmentDto extends createZodDto(CloseCommitmentSchema) {}

const Uuid = new ParseUUIDPipe({ version: '4' });

/** E27 / US-121: cost centres and projects, their budgets, their report, and commitments. */
@Requires('business')
@Controller('spaces/:id')
export class DimensionsController {
  constructor(private readonly dimensions: DimensionsService) {}

  @Get('dimensions')
  async view(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Query('month') month: string | undefined): Promise<DimensionsView> {
    if (!month || !Month.safeParse(month).success) throw new AppError(HttpStatus.BAD_REQUEST, 'month_invalid', 'Give a month as YYYY-MM.');
    return this.dimensions.view(auth.user.id, spaceId, month);
  }

  @Post('dimensions')
  @HttpCode(HttpStatus.CREATED)
  async create(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Body() body: ValueDto): Promise<{ value: ValueView }> {
    return { value: await this.dimensions.createValue(auth.user, spaceId, body) };
  }

  @Post('dimensions/:valueId/archive')
  @HttpCode(HttpStatus.OK)
  async archive(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Param('valueId', Uuid) valueId: string, @Body() body: ArchiveDto): Promise<{ value: ValueView }> {
    return { value: await this.dimensions.setArchived(auth.user, spaceId, valueId, body.archived) };
  }

  /** FR-279: a cost centre's or project's own budget for a month. */
  @Put('dimensions/:valueId/budget')
  @HttpCode(HttpStatus.NO_CONTENT)
  async budget(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Param('valueId', Uuid) valueId: string, @Body() body: DimensionBudgetDto): Promise<void> {
    await this.dimensions.setBudget(auth.user, spaceId, valueId, body);
  }

  /** FR-279: any entry's income and expense lines, put in a cost centre and a project (null takes them out). */
  @Put('entries/:entryId/dimensions')
  @HttpCode(HttpStatus.OK)
  async tag(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Param('entryId', Uuid) entryId: string, @Body() body: TagDto): Promise<{ lines: number }> {
    return this.dimensions.tagEntry(auth.user, spaceId, entryId, body);
  }

  /** FR-280: a commitment — tracked, never a payable. */
  @Post('commitments')
  @HttpCode(HttpStatus.CREATED)
  async commit(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Uuid) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CommitmentDto,
  ): Promise<{ commitment: CommitmentView }> {
    return { commitment: await this.dimensions.createCommitment(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Post('commitments/:commitmentId/close')
  @HttpCode(HttpStatus.OK)
  async close(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Uuid) spaceId: string,
    @Param('commitmentId', Uuid) commitmentId: string,
    @Body() body: CloseCommitmentDto,
  ): Promise<{ commitment: CommitmentView }> {
    return { commitment: await this.dimensions.closeCommitment(auth.user, spaceId, commitmentId, body) };
  }
}
