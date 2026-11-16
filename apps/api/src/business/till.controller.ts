import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { TillDayView, TillService } from './till.service';
import { Requires } from '../commercial/requires';

const TillQuery = z.object({ date: z.iso.date().optional(), accountId: z.uuid().optional() });
class TillQueryDto extends createZodDto(TillQuery) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });

/** US-051: the till's day. Counting it is POST cash-counts, with the bills and coins if counted that way. */
@Requires('business')
@Controller('spaces/:id/till')
export class TillController {
  constructor(private readonly till: TillService) {}

  @Get()
  async day(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() q: TillQueryDto): Promise<{ till: TillDayView }> {
    return { till: await this.till.day(auth.user.id, spaceId, q) };
  }
}
