import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { PeriodsController } from './periods.controller';
import { RolloverService } from './rollover.service';

/** E10: periods — rollover now; month summary, close and year review follow. */
@Module({
  imports: [SpacesModule],
  controllers: [PeriodsController],
  providers: [RolloverService],
  exports: [RolloverService],
})
export class PeriodsModule {}
