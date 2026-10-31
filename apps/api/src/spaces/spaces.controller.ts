import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { SpacesService, SpaceView } from './spaces.service';

type SpaceListItem = SpaceView & { isActive: boolean };

@Controller('spaces')
export class SpacesController {
  constructor(private readonly spaces: SpacesService) {}

  /** GET /v1/spaces — the spaces the actor may read, with the session's active one marked. */
  @Get()
  async list(@CurrentSession() auth: ActiveSession): Promise<{ spaces: SpaceListItem[] }> {
    const list = await this.spaces.listForUser(auth.user.id);
    return { spaces: list.map((s) => ({ ...s, isActive: s.id === auth.activeSpaceId })) };
  }

  @Get(':id')
  async get(
    @CurrentSession() auth: ActiveSession,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<{ space: SpaceView }> {
    return { space: await this.spaces.requireMembership(auth.user.id, id) };
  }
}
