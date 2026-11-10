import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { Requires } from '../commercial/requires';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { CountView, LocationsService, LocationsView, LocationView, TransferView } from './locations.service';

const Quantity = z.string().trim().min(1).max(14);

export const LocationSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();
export class LocationDto extends createZodDto(LocationSchema) {}
export const TransferSchema = z
  .object({ itemId: z.uuid(), fromLocationId: z.uuid(), toLocationId: z.uuid(), quantity: Quantity, sentOn: z.iso.date().optional(), note: z.string().trim().min(1).max(200).optional() })
  .strict();
export class TransferDto extends createZodDto(TransferSchema) {}
export const ReceiveSchema = z.object({ receivedOn: z.iso.date().optional() }).strict();
export class ReceiveDto extends createZodDto(ReceiveSchema) {}
export const CountSchema = z
  .object({ locationId: z.uuid(), countedOn: z.iso.date().optional(), lines: z.array(z.object({ itemId: z.uuid(), counted: Quantity }).strict()).min(1).max(500) })
  .strict();
export class CountDto extends createZodDto(CountSchema) {}
export const ResolveSchema = z.object({ action: z.enum(['adjust', 'carry']), reason: z.string().trim().min(1).max(300).optional() }).strict();
export class ResolveDto extends createZodDto(ResolveSchema) {}

const Uuid = new ParseUUIDPipe({ version: '4' });

/** E28 / FR-285–FR-287: stock per location, transfers between them, and counts. */
@Requires('business')
@Controller('spaces/:id')
export class LocationsController {
  constructor(private readonly locations: LocationsService) {}

  @Get('stock-locations')
  async view(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string): Promise<LocationsView> {
    return this.locations.view(auth.user.id, spaceId);
  }

  @Post('stock-locations')
  @HttpCode(HttpStatus.CREATED)
  async create(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Body() body: LocationDto): Promise<{ location: LocationView }> {
    return { location: await this.locations.createLocation(auth.user, spaceId, body.name) };
  }

  @Post('stock-locations/:locationId/archive')
  @HttpCode(HttpStatus.OK)
  async archive(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Param('locationId', Uuid) locationId: string): Promise<{ location: LocationView }> {
    return { location: await this.locations.archiveLocation(auth.user, spaceId, locationId) };
  }

  /** FR-286: sent — in transit until received; no value moves. */
  @Post('stock-transfers')
  @HttpCode(HttpStatus.CREATED)
  async send(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Uuid) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: TransferDto,
  ): Promise<{ transfer: TransferView }> {
    return { transfer: await this.locations.send(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Post('stock-transfers/:transferId/receive')
  @HttpCode(HttpStatus.OK)
  async receive(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Param('transferId', Uuid) transferId: string, @Body() body: ReceiveDto): Promise<{ transfer: TransferView }> {
    return { transfer: await this.locations.receive(auth.user, spaceId, transferId, body.receivedOn) };
  }

  /** FR-287: a count, its variances worked out against the books. */
  @Post('stock-counts')
  @HttpCode(HttpStatus.CREATED)
  async count(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Uuid) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CountDto,
  ): Promise<{ count: CountView }> {
    return { count: await this.locations.count(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** FR-287: a variance adjusted into the books, or carried with a reason. */
  @Post('stock-counts/:countId/lines/:itemId/resolve')
  @HttpCode(HttpStatus.OK)
  async resolve(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Uuid) spaceId: string,
    @Param('countId', Uuid) countId: string,
    @Param('itemId', Uuid) itemId: string,
    @Body() body: ResolveDto,
  ): Promise<{ count: CountView }> {
    return { count: await this.locations.resolve(auth.user, spaceId, countId, itemId, body) };
  }
}
