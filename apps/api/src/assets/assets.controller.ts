import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { ASSET_CATEGORIES, VALUATION_BASES } from '../db/schema';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { AssetRegister, AssetsService, AssetView } from './assets.service';
import { Requires } from '../commercial/requires';

/** Zero is a real valuation (worthless, said so); it is not the same as having none. */
const ValuationAmount = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);

export const ValuationSchema = z.object({
  amountMinor: ValuationAmount,
  valuedOn: z.iso.date().optional(),
  basis: z.enum(VALUATION_BASES),
  note: z.string().trim().min(1).max(200).optional(),
});
export class ValuationDto extends createZodDto(ValuationSchema) {}

export const AssetSchema = z.object({
  description: z.string().trim().min(1).max(120),
  category: z.enum(ASSET_CATEGORIES),
  acquiredOn: z.iso.date(),
  costMinor: ValuationAmount.optional(),
  note: z.string().trim().min(1).max(200).optional(),
  valuation: ValuationSchema.optional(),
});
export class AssetDto extends createZodDto(AssetSchema) {}

export const AssetEditSchema = z
  .object({
    description: z.string().trim().min(1).max(120).optional(),
    category: z.enum(ASSET_CATEGORIES).optional(),
    acquiredOn: z.iso.date().optional(),
    costMinor: ValuationAmount.nullable().optional(),
    note: z.string().trim().min(1).max(200).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Change something.' });
export class AssetEditDto extends createZodDto(AssetEditSchema) {}

export const DisposeSchema = z.object({
  disposedOn: z.iso.date().optional(),
  note: z.string().trim().min(1).max(200).optional(),
});
export class DisposeDto extends createZodDto(DisposeSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const Uuid = new ParseUUIDPipe({ version: '4' });

/** US-031: the asset register and its dated valuations. */
@Requires('assets')
@Controller('spaces/:id/assets')
export class AssetsController {
  constructor(private readonly assets: AssetsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: AssetDto,
  ): Promise<{ asset: AssetView }> {
    return { asset: await this.assets.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<AssetRegister> {
    return this.assets.list(auth.user.id, spaceId);
  }

  @Get(':assetId')
  async get(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('assetId', Uuid) assetId: string): Promise<{ asset: AssetView }> {
    return { asset: await this.assets.get(auth.user.id, spaceId, assetId) };
  }

  @Patch(':assetId')
  async edit(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('assetId', Uuid) assetId: string,
    @Body() body: AssetEditDto,
  ): Promise<{ asset: AssetView }> {
    return { asset: await this.assets.edit(auth.user, spaceId, assetId, body) };
  }

  @Post(':assetId/valuations')
  @HttpCode(HttpStatus.CREATED)
  async value(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('assetId', Uuid) assetId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ValuationDto,
  ): Promise<{ asset: AssetView }> {
    return { asset: await this.assets.value(auth.user, spaceId, assetId, requireIdempotencyKey(key), body) };
  }

  /** US-032: sold, given away or lost on a date; it leaves net worth from that day. */
  @Post(':assetId/dispose')
  @HttpCode(HttpStatus.OK)
  async dispose(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('assetId', Uuid) assetId: string,
    @Body() body: DisposeDto,
  ): Promise<{ asset: AssetView }> {
    return { asset: await this.assets.dispose(auth.user, spaceId, assetId, body) };
  }

  @Post(':assetId/restore')
  @HttpCode(HttpStatus.OK)
  async restore(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('assetId', Uuid) assetId: string): Promise<{ asset: AssetView }> {
    return { asset: await this.assets.restore(auth.user, spaceId, assetId) };
  }

  /** The document itself is the body, its type in Content-Type and its name (URI-encoded) in X-Filename. */
  @Post(':assetId/valuations/:valuationId/evidence')
  @HttpCode(HttpStatus.CREATED)
  async evidence(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('assetId', Uuid) assetId: string,
    @Param('valuationId', Uuid) valuationId: string,
    @Headers('content-type') contentType: string | undefined,
    @Headers('x-filename') filename: string | undefined,
    @Body() body: unknown,
  ): Promise<{ asset: AssetView }> {
    return { asset: await this.assets.attachEvidence(auth.user, spaceId, assetId, valuationId, { body, contentType, filename }) };
  }
}
