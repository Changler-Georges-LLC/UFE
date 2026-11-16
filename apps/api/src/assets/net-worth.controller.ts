import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { NetWorthService, NetWorthView } from './net-worth.service';

export const NetWorthQuerySchema = z.object({ asOf: z.iso.date().optional() });
export class NetWorthQueryDto extends createZodDto(NetWorthQuerySchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });

/** US-032: GET /v1/spaces/:id/net-worth?asOf=YYYY-MM-DD — today when absent. */
@Controller('spaces/:id/net-worth')
export class NetWorthController {
  constructor(private readonly netWorth: NetWorthService) {}

  @Get()
  async get(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() query: NetWorthQueryDto): Promise<NetWorthView> {
    return this.netWorth.compute(auth.user.id, spaceId, query.asOf);
  }
}
