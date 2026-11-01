import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { Clock } from '../common/clock';
import { CreateSpaceDto } from './spaces.dto';
import { SpacesService, SpaceView } from './spaces.service';

type SpaceListItem = SpaceView & { isActive: boolean };

@Controller('spaces')
export class SpacesController {
  constructor(
    private readonly spaces: SpacesService,
    private readonly clock: Clock,
  ) {}

  /** GET /v1/spaces — the spaces the actor may read, with the session's active one marked. */
  @Get()
  async list(@CurrentSession() auth: ActiveSession): Promise<{ spaces: SpaceListItem[] }> {
    const list = await this.spaces.listForUser(auth.user.id);
    return { spaces: list.map((s) => ({ ...s, isActive: s.id === auth.activeSpaceId })) };
  }

  /** POST /v1/spaces — create a household (US-004) or business (US-005) space. The active space does not change. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(@CurrentSession() auth: ActiveSession, @Body() body: CreateSpaceDto): Promise<{ space: SpaceView }> {
    return { space: await this.spaces.createSharedSpace(auth.user.id, body, this.clock.now()) };
  }

  @Get(':id')
  async get(
    @CurrentSession() auth: ActiveSession,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<{ space: SpaceView }> {
    return { space: await this.spaces.requireMembership(auth.user.id, id) };
  }
}
