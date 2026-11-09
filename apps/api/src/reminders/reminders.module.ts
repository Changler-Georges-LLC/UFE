import { Module } from '@nestjs/common';
import { CreditModule } from '../credit/credit.module';
import { InsuranceModule } from '../insurance/insurance.module';
import { DocumentsModule } from '../documents/documents.module';
import { MailModule } from '../mail/mail-queue';
import { InternalController, PreferencesController } from './reminders.controller';
import { RemindersService } from './reminders.service';

@Module({
  imports: [MailModule, DocumentsModule, CreditModule, InsuranceModule],
  controllers: [PreferencesController, InternalController],
  providers: [RemindersService],
})
export class RemindersModule {}
