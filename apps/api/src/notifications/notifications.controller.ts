import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { NotificationsService, NotificationView } from './notifications.service';

/** US-083: the person's notification centre — across every space they are in. */
@Controller('me/notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession): Promise<{ notifications: NotificationView[]; unread: number }> {
    return this.notifications.list(auth.user.id);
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
