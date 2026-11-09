import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { AccrualsController } from './accruals.controller';
import { AccrualsService } from './accruals.service';

/** E27 / US-119: accruals, prepayments and deferred income. */
@Module({
  imports: [SpacesModule],
  controllers: [AccrualsController],
  providers: [AccrualsService],
})
export class AccrualsModule {}
