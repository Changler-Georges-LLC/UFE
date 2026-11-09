import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { DELIVERY_MODES, NOTIFICATION_CATEGORIES, type NotificationCategory } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { NotificationsService, NotificationView, SpacePreferences } from './notifications.service';

const PreferenceSchema = z.object({ spaceId: z.string().uuid(), category: z.enum(NOTIFICATION_CATEGORIES), mode: z.enum(DELIVERY_MODES) });
class PreferenceDto extends createZodDto(PreferenceSchema) {}
const ListQuerySchema = z.object({ digest: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
class ListQueryDto extends createZodDto(ListQuerySchema) {}

/** US-083: the person's notification centre — across every space they are in. */
@Controller('me/notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  /** `?digest=YYYY-MM-DD`: what one week's digest carried. */
  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Query() query: ListQueryDto): Promise<{ notifications: NotificationView[]; unread: number; digest: { weekOf: string } | null }> {
    return this.notifications.list(auth.user.id, { digest: query.digest });
  }

  /** US-084 / FR-171: per space and per category — right away, in the weekly digest, or off. */
  @Get('preferences')
  async preferences(@CurrentSession() auth: ActiveSession): Promise<{ categories: readonly NotificationCategory[]; cannotTurnOff: readonly NotificationCategory[]; spaces: SpacePreferences[] }> {
    return this.notifications.preferences(auth.user.id);
  }

  @Put('preferences')
  async setPreference(@CurrentSession() auth: ActiveSession, @Body() body: PreferenceDto): Promise<{ preferences: SpacePreferences }> {
    return { preferences: await this.notifications.setPreference(auth.user.id, body) };
  }

  @Get('unread')
  async unread(@CurrentSession() auth: ActiveSession): Promise<{ unread: number }> {
    return { unread: await this.notifications.unread(auth.user.id) };
  }

  /** AC-15.4: opening one lands on its object — in its space. */
  @Post(':nid/open')
  @HttpCode(HttpStatus.OK)
  async open(@CurrentSession() auth: ActiveSession, @Param('nid', new ParseUUIDPipe({ version: '4' })) id: string): Promise<{ href: string; spaceId: string | null }> {
    return this.notifications.open(auth.user.id, auth.session.id, id);
  }

  @Post('read-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  async readAll(@CurrentSession() auth: ActiveSession): Promise<void> {
    await this.notifications.readAll(auth.user.id);
  }
}
