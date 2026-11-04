import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { RefundsService } from './refunds.service';
import { SpendingController } from './spending.controller';
import { SpendingService } from './spending.service';

@Module({
  imports: [SpacesModule],
  controllers: [SpendingController],
  providers: [SpendingService, RefundsService],
})
export class SpendingModule {}
