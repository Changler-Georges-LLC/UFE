import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { PeriodsModule } from '../periods/periods.module';
import { SpacesModule } from '../spaces/spaces.module';
import { ClientsController, ReviewController } from './review.controller';
import { ReviewService } from './review.service';

/** E31 / US-131: review that stays review — flags, document requests, comments, prepared closes. */
@Module({
  imports: [SpacesModule, PeriodsModule, NotificationsModule],
  controllers: [ReviewController, ClientsController],
  providers: [ReviewService],
})
export class ReviewModule {}
