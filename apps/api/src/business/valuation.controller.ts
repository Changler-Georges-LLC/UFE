import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { VALUATION_METHODS } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { Requires } from '../commercial/requires';
import { ValuationService, ValuationView } from './valuation.service';

export const ItemClassSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();
export class ItemClassDto extends createZodDto(ItemClassSchema) {}
export const ItemClassAssignSchema = z.object({ classId: z.uuid().nullable() }).strict();
export class ItemClassAssignDto extends createZodDto(ItemClassAssignSchema) {}
export const ValuationMethodSchema = z
  .object({
    classId: z.uuid().nullable(),
    method: z.enum(VALUATION_METHODS),
    // FR-281: who reviewed the choice, by name — required, never assumed.
    reviewerName: z.string().trim().min(3).max(120),
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export class ValuationMethodDto extends createZodDto(ValuationMethodSchema) {}

const Uuid = new ParseUUIDPipe({ version: '4' });

/** E28 / US-122: valuation methods per item class, and what each would make of the stock. */
@Requires('business')
@Controller('spaces/:id')
export class ValuationController {
  constructor(private readonly valuation: ValuationService) {}

  @Get('valuation')
  async view(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string): Promise<ValuationView> {
    return this.valuation.view(auth.user.id, spaceId);
  }

  @Post('item-classes')
  @HttpCode(HttpStatus.CREATED)
  async createClass(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Body() body: ItemClassDto): Promise<{ itemClass: { id: string; name: string } }> {
    return { itemClass: await this.valuation.createClass(auth.user, spaceId, body.name) };
  }

  @Put('items/:itemId/class')
  @HttpCode(HttpStatus.NO_CONTENT)
  async assign(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Param('itemId', Uuid) itemId: string, @Body() body: ItemClassAssignDto): Promise<void> {
    await this.valuation.assignClass(auth.user, spaceId, itemId, body.classId);
  }

  /** FR-281, FR-283: a method adopted, with its date and reviewer; its effect posted today, never backwards. */
  @Post('valuation/methods')
  @HttpCode(HttpStatus.CREATED)
  async method(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Body() body: ValuationMethodDto): Promise<ValuationView> {
    return this.valuation.setMethod(auth.user, spaceId, body);
  }
}
