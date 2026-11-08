import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AuditEvent, AuditService } from './audit.service';

const AuditQuery = z.object({
  object: z.uuid().optional(),
  table: z.string().regex(/^[a-z_]{1,63}$/).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
class AuditQueryDto extends createZodDto(AuditQuery) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });

/** US-067 / FR-136: GET /v1/spaces/:id/audit — the space's trail, newest first, for its owner. */
@Controller('spaces/:id/audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() q: AuditQueryDto): Promise<{ events: AuditEvent[]; next: number | null }> {
    return this.audit.list(auth.user.id, spaceId, q);
  }
}
