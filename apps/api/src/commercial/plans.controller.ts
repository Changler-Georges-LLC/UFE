import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { Public, CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { SpacesService } from '../spaces/spaces.service';
import { CatalogueView, CatalogueService } from './catalogue.service';
import { EntitlementsService, SpacePlanView } from './entitlements.service';

/** E14: GET /v1/plans?market= — the catalogue, public (FR-152: the price is shown before anything else). */
@Controller('plans')
export class PlansController {
  constructor(private readonly catalogue: CatalogueService) {}

  @Public()
  @Get()
  async list(@Query('market') market?: string): Promise<{ catalogue: CatalogueView }> {
    return { catalogue: await this.catalogue.current(market ?? 'DO') };
  }
}

/** GET /v1/spaces/:id/plan — what this space is on, its trial, and what it may do. */
@Controller('spaces/:id/plan')
export class SpacePlanController {
  constructor(
    private readonly entitlements: EntitlementsService,
    private readonly spaces: SpacesService,
  ) {}

  @Get()
  async get(@CurrentSession() auth: ActiveSession, @Param('id', new ParseUUIDPipe({ version: '4' })) spaceId: string): Promise<{ plan: SpacePlanView }> {
    await this.spaces.requireMembership(auth.user.id, spaceId);
    return { plan: await this.entitlements.view(spaceId) };
  }
}
