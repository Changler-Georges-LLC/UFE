import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { MailModule } from '../mail/mail-queue';
import { InternalController, PreferencesController } from './reminders.controller';
import { RemindersService } from './reminders.service';

@Module({
  imports: [MailModule, DocumentsModule],
  controllers: [PreferencesController, InternalController],
  providers: [RemindersService],
})
export class RemindersModule {}
