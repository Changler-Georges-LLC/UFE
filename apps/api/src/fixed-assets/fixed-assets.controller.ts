import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { DEPRECIATION_METHODS } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { Requires } from '../commercial/requires';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { AssetDetail, AssetSummary, FixedAssetsService, RunResult } from './fixed-assets.service';

const Text = (min: number, max: number) => z.string().trim().min(min).max(max);
const Minor = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);
const Positive = z.string().regex(/^[1-9][0-9]{0,15}$/);
const Life = z.number().int().min(1).max(1200);
const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export const AssetSchema = z
  .object({
    name: Text(1, 120),
    location: Text(1, 120).optional(),
    acquiredOn: z.iso.date(),
    costMinor: Positive,
    fundingAccountId: z.uuid(),
    method: z.enum(DEPRECIATION_METHODS),
    usefulLifeMonths: Life,
    residualMinor: Minor,
  })
  .strict();
export class AssetDto extends createZodDto(AssetSchema) {}

export const PolicyChangeSchema = z
  .object({
    method: z.enum(DEPRECIATION_METHODS).optional(),
    usefulLifeMonths: Life.optional(),
    residualMinor: Minor.optional(),
    reason: Text(5, 500),
  })
  .strict();
export class PolicyChangeDto extends createZodDto(PolicyChangeSchema) {}

export const RunSchema = z.object({ through: Month }).strict();
export class RunDto extends createZodDto(RunSchema) {}

export const ImpairmentSchema = z
  .object({
    impairedOn: z.iso.date(),
    amountMinor: Positive,
    // FR-274: the basis in the owner's own words — a sentence, not a tick.
    basis: Text(10, 1000),
  })
  .strict();
export class ImpairmentDto extends createZodDto(ImpairmentSchema) {}

export const DisposalSchema = z
  .object({
    disposedOn: z.iso.date(),
    proceedsMinor: Minor,
    proceedsAccountId: z.uuid().optional(),
  })
  .strict();
export class DisposalDto extends createZodDto(DisposalSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });

/** E27 / US-118: a business's asset register and its depreciation, from a stated policy. */
@Requires('business')
@Controller('spaces/:id/fixed-assets')
export class FixedAssetsController {
  constructor(private readonly assets: FixedAssetsService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ assets: AssetSummary[] }> {
    return { assets: await this.assets.list(auth.user.id, spaceId) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: AssetDto,
  ): Promise<{ asset: AssetDetail }> {
    return { asset: await this.assets.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** FR-271: posts every month not yet posted, through a month that has ended. */
  @Post('depreciation')
  @HttpCode(HttpStatus.OK)
  async run(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: RunDto): Promise<{ run: RunResult }> {
    return { run: await this.assets.run(auth.user, spaceId, body.through) };
  }

  @Get(':assetId')
  async detail(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('assetId', SpaceId) assetId: string): Promise<{ asset: AssetDetail }> {
    return { asset: await this.assets.detail(auth.user.id, spaceId, assetId) };
  }

  /** FR-272: a new policy version, from the first month not yet posted. */
  @Post(':assetId/policy')
  @HttpCode(HttpStatus.CREATED)
  async policy(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('assetId', SpaceId) assetId: string,
    @Body() body: PolicyChangeDto,
  ): Promise<{ asset: AssetDetail }> {
    return { asset: await this.assets.changePolicy(auth.user, spaceId, assetId, body) };
  }

  @Post(':assetId/impairments')
  @HttpCode(HttpStatus.CREATED)
  async impair(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('assetId', SpaceId) assetId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ImpairmentDto,
  ): Promise<{ asset: AssetDetail }> {
    return { asset: await this.assets.impair(auth.user, spaceId, assetId, requireIdempotencyKey(key), body) };
  }

  /** FR-273: the asset leaves the books, with its gain or loss against book value. */
  @Post(':assetId/disposal')
  @HttpCode(HttpStatus.CREATED)
  async dispose(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('assetId', SpaceId) assetId: string,
    @Body() body: DisposalDto,
  ): Promise<{ asset: AssetDetail }> {
    return { asset: await this.assets.dispose(auth.user, spaceId, assetId, body) };
  }
}
