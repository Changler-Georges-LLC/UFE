import { Global, Module } from '@nestjs/common';
import { MailModule } from '../mail/mail-queue';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

/** E15: the notification centre (US-083) and its preferences (US-084). Global, so whatever raises an event can notify. */
@Global()
@Module({
  imports: [MailModule],
  controllers: [NotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
