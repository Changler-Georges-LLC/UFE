import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail-queue';
import { InternalController, PreferencesController } from './reminders.controller';
import { RemindersService } from './reminders.service';

@Module({
  imports: [MailModule],
  controllers: [PreferencesController, InternalController],
  providers: [RemindersService],
})
export class RemindersModule {}
