import { Controller, Get, HttpStatus, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { PositionService, PositionView } from './position.service';

const Day = z.iso.date();
const uuid = new ParseUUIDPipe({ version: '4' });

/** E30 / US-129: the whole position, in five sections, against the person's own earlier position. */
@Controller('spaces/:spaceId/position')
export class PositionController {
  constructor(private readonly position: PositionService) {}

  @Get()
  async view(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Query('since') since?: string): Promise<PositionView> {
    if (since && !Day.safeParse(since).success) throw new AppError(HttpStatus.BAD_REQUEST, 'period_invalid', 'Dates are YYYY-MM-DD.');
    return this.position.view(auth.user.id, spaceId, since);
  }
}
