import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { ControlsService, ControlsView } from './controls.service';
import { Requires } from '../commercial/requires';

const SpaceId = new ParseUUIDPipe({ version: '4' });

/** US-046: where a business's control accounts stand, and the re-check that resolves an incident. */
@Requires('business')
@Controller('spaces/:id/controls')
export class ControlsController {
  constructor(private readonly controls: ControlsService) {}

  @Get()
  async status(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<ControlsView> {
    return this.controls.status(auth.user.id, spaceId);
  }

  @Post('check')
  @HttpCode(HttpStatus.OK)
  async recheck(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<ControlsView> {
    return this.controls.recheck(auth.user.id, spaceId);
  }
}
