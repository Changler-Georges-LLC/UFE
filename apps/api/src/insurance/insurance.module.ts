import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { InsuranceController } from './insurance.controller';
import { InsuranceService } from './insurance.service';

/** E25 / US-114: insurance policies, renewals and claims. */
@Module({
  imports: [SpacesModule],
  controllers: [InsuranceController],
  providers: [InsuranceService],
  exports: [InsuranceService],
})
export class InsuranceModule {}
