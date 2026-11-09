import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { RetirementController } from './retirement.controller';
import { RetirementService } from './retirement.service';

/** E25 / US-115: retirement records and gaps. */
@Module({
  imports: [SpacesModule],
  controllers: [RetirementController],
  providers: [RetirementService],
})
export class RetirementModule {}
