import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import type { Commitments } from './commitments';
import { GoalAction, GoalsService, GoalView } from './goals.service';
import { Requires } from '../commercial/requires';

const Months = z.number().int().min(1).max(24);

/** A custom goal names its amount; an emergency fund names its months and the amount is derived (US-030). */
export const GoalSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: z.enum(['custom', 'emergency_fund']).default('custom'),
    targetMinor: AmountMinor.optional(),
    months: Months.optional(),
    targetDate: z.iso.date(),
    linkedAccountId: z.uuid().optional(),
    note: z.string().trim().min(1).max(200).optional(),
  })
  .refine((v) => (v.kind === 'custom' ? v.targetMinor !== undefined && v.months === undefined : v.months !== undefined && v.targetMinor === undefined), {
    message: 'A custom goal takes targetMinor; an emergency fund takes months instead.',
    path: ['targetMinor'],
  });
export class GoalDto extends createZodDto(GoalSchema) {}

export const GoalEditSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    targetMinor: AmountMinor.optional(),
    months: Months.optional(),
    targetDate: z.iso.date().optional(),
    linkedAccountId: z.uuid().nullable().optional(),
    note: z.string().trim().min(1).max(200).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Change something.' });
export class GoalEditDto extends createZodDto(GoalEditSchema) {}

export const ReasonSchema = z.object({ reason: z.string().trim().min(1).max(200).optional() });
export class ReasonDto extends createZodDto(ReasonSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const GoalId = new ParseUUIDPipe({ version: '4' });

/** US-028: goals with a target and a date, and everything that happens to them. */
@Requires('goals')
@Controller('spaces/:id/goals')
export class GoalsController {
  constructor(private readonly goals: GoalsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: GoalDto,
  ): Promise<{ goal: GoalView }> {
    return { goal: await this.goals.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ goals: GoalView[] }> {
    return { goals: await this.goals.list(auth.user.id, spaceId) };
  }

  /** US-030: monthly committed outflows and their lines — what an emergency fund is measured in. */
  @Get('commitments')
  async commitments(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ commitments: Commitments }> {
    return { commitments: await this.goals.commitments(auth.user.id, spaceId) };
  }

  @Get(':goalId')
  async get(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('goalId', GoalId) goalId: string,
  ): Promise<{ goal: GoalView }> {
    return { goal: await this.goals.get(auth.user.id, spaceId, goalId) };
  }

  @Patch(':goalId')
  async edit(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('goalId', GoalId) goalId: string,
    @Body() body: GoalEditDto,
  ): Promise<{ goal: GoalView }> {
    return { goal: await this.goals.edit(auth.user, spaceId, goalId, body) };
  }

  /** POST …/goals/:goalId/{pause|resume|achieve|abandon|reopen}. A pause needs its reason (FR-063). */
  @Post(':goalId/:action')
  @HttpCode(HttpStatus.OK)
  async act(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('goalId', GoalId) goalId: string,
    @Param('action') action: string,
    @Body() body: ReasonDto,
  ): Promise<{ goal: GoalView }> {
    const known: GoalAction[] = ['pause', 'resume', 'achieve', 'abandon', 'reopen'];
    if (!known.includes(action as GoalAction)) throw new AppError(HttpStatus.NOT_FOUND, 'not_found', 'Unknown action.');
    return { goal: await this.goals.act(auth.user, spaceId, goalId, action as GoalAction, body?.reason) };
  }
}
