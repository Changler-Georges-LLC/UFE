import { Module } from '@nestjs/common';
import { CreditModule } from '../credit/credit.module';
import { InsuranceModule } from '../insurance/insurance.module';
import { DocumentsModule } from '../documents/documents.module';
import { MailModule } from '../mail/mailer';
import { DailyReminderRun } from './daily-run';
import { InternalController, PreferencesController } from './reminders.controller';
import { RemindersService } from './reminders.service';

@Module({
  imports: [MailModule, DocumentsModule, CreditModule, InsuranceModule],
  controllers: [PreferencesController, InternalController],
  providers: [RemindersService, DailyReminderRun],
  exports: [DailyReminderRun],
})
export class RemindersModule {}
