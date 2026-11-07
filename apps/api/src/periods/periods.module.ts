import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { PeriodsController } from './periods.controller';
import { CloseService } from './close.service';
import { RolloverService } from './rollover.service';
import { SummaryService } from './summary.service';

/** E10: periods — rollover now; month summary, close and year review follow. */
@Module({
  imports: [SpacesModule],
  controllers: [PeriodsController],
  providers: [RolloverService, SummaryService, CloseService],
  exports: [RolloverService, SummaryService, CloseService],
})
export class PeriodsModule {}
