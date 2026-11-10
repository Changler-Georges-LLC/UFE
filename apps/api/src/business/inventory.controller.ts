import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { ADJUSTMENT_REASONS, ITEM_KINDS } from '../db/schema';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { InventoryService, ItemView, MovementView, StockView } from './inventory.service';
import { Requires } from '../commercial/requires';

const Text = (max: number) => z.string().trim().min(1).max(max);
const Minor = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);

export const ItemSchema = z.object({
  name: Text(120),
  unit: Text(30),
  kind: z.enum(ITEM_KINDS),
  costMinor: Minor.optional(),
  priceMinor: Minor.optional(),
});
export class ItemDto extends createZodDto(ItemSchema) {}

export const ItemEditSchema = ItemSchema.partial()
  .extend({ archived: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, { message: 'Change something.' });
export class ItemEditDto extends createZodDto(ItemEditSchema) {}

export const StockPurchaseSchema = z.object({
  quantity: z.string().trim().max(14),
  costMinor: z.string().regex(/^[1-9][0-9]{0,15}$/),
  moneyAccountId: z.uuid(),
  purchasedOn: z.iso.date().optional(),
  note: Text(200).optional(),
  locationId: z.uuid().optional(),
});
export class StockPurchaseDto extends createZodDto(StockPurchaseSchema) {}

export const StockAdjustmentSchema = z.object({
  direction: z.enum(['down', 'up']),
  quantity: z.string().trim().max(14),
  reason: z.enum(ADJUSTMENT_REASONS),
  adjustedOn: z.iso.date().optional(),
  note: Text(200).optional(),
  locationId: z.uuid().optional(),
});
export class StockAdjustmentDto extends createZodDto(StockAdjustmentSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const Uuid = new ParseUUIDPipe({ version: '4' });

/** US-047: a business's items, its stock on hand and what it cost. */
@Requires('business')
@Controller('spaces/:id/items')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  async stock(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<StockView> {
    return this.inventory.stock(auth.user.id, spaceId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ItemDto,
  ): Promise<{ item: ItemView }> {
    return { item: await this.inventory.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get(':itemId')
  async item(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('itemId', Uuid) itemId: string,
  ): Promise<{ item: ItemView; movements: MovementView[] }> {
    return this.inventory.item(auth.user.id, spaceId, itemId);
  }

  @Patch(':itemId')
  async edit(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('itemId', Uuid) itemId: string,
    @Body() body: ItemEditDto,
  ): Promise<{ item: ItemView }> {
    return { item: await this.inventory.edit(auth.user, spaceId, itemId, body) };
  }

  /** RCP-21: stock bought and paid at once. Bought on credit, it is a line of a supplier bill. */
  @Post(':itemId/purchases')
  @HttpCode(HttpStatus.CREATED)
  async purchase(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('itemId', Uuid) itemId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: StockPurchaseDto,
  ): Promise<{ item: ItemView }> {
    return { item: await this.inventory.purchase(auth.user, spaceId, itemId, requireIdempotencyKey(key), body) };
  }

  /** US-048 / FR-097: stock adjusted with a mandatory reason; quantity and value move together. */
  @Post(':itemId/adjustments')
  @HttpCode(HttpStatus.CREATED)
  async adjust(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('itemId', Uuid) itemId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: StockAdjustmentDto,
  ): Promise<{ item: ItemView }> {
    return { item: await this.inventory.adjust(auth.user, spaceId, itemId, requireIdempotencyKey(key), body) };
  }
}
