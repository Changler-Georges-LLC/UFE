import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { DEPENDENT_RELATIONSHIPS } from '../db/schema';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { MonthQueryDto } from './contributions.controller';
import { DependentsService, DependentsView, DependentView } from './dependents.service';
import { Requires } from '../commercial/requires';

export const DependentSchema = z.object({
  name: z.string().trim().min(1).max(80),
  relationship: z.enum(DEPENDENT_RELATIONSHIPS),
  note: z.string().trim().min(1).max(200).optional(),
  categoryAccountIds: z.array(z.uuid()).max(20).optional(),
});
export class DependentDto extends createZodDto(DependentSchema) {}

export const DependentEditSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    relationship: z.enum(DEPENDENT_RELATIONSHIPS).optional(),
    note: z.string().trim().min(1).max(200).nullable().optional(),
    categoryAccountIds: z.array(z.uuid()).max(20).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Change something.' });
export class DependentEditDto extends createZodDto(DependentEditSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const Uuid = new ParseUUIDPipe({ version: '4' });

/** US-037: dependents and what they cost. */
@Requires('dependents')
@Controller('spaces/:id/dependents')
export class DependentsController {
  constructor(private readonly dependents: DependentsService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() query: MonthQueryDto): Promise<DependentsView> {
    return this.dependents.list(auth.user.id, spaceId, query.month);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: DependentDto,
  ): Promise<{ dependent: DependentView }> {
    return { dependent: await this.dependents.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Patch(':dependentId')
  async edit(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('dependentId', Uuid) dependentId: string,
    @Body() body: DependentEditDto,
  ): Promise<{ dependent: DependentView }> {
    return { dependent: await this.dependents.edit(auth.user, spaceId, dependentId, body) };
  }

  @Post(':dependentId/archive')
  @HttpCode(HttpStatus.OK)
  async archive(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('dependentId', Uuid) dependentId: string): Promise<{ dependent: DependentView }> {
    return { dependent: await this.dependents.setArchived(auth.user, spaceId, dependentId, true) };
  }

  @Post(':dependentId/unarchive')
  @HttpCode(HttpStatus.OK)
  async unarchive(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('dependentId', Uuid) dependentId: string): Promise<{ dependent: DependentView }> {
    return { dependent: await this.dependents.setArchived(auth.user, spaceId, dependentId, false) };
  }
}
