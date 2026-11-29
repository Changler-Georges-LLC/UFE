import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail-queue';
import { FeedbackController, InternalFeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';

/** People's feedback to the team: kept, emailed to the team's inbox, and listed back to the sender. */
@Module({
  imports: [MailModule],
  controllers: [FeedbackController, InternalFeedbackController],
  providers: [FeedbackService],
})
export class FeedbackModule {}
