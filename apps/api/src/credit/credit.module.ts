import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { CreditController } from './credit.controller';
import { CreditService } from './credit.service';
import { DisputesController } from './disputes.controller';
import { DisputesService } from './disputes.service';

/** E25: credit, insurance and retirement records — organised, explained, never opined on. */
@Module({
  imports: [SpacesModule],
  controllers: [DisputesController, CreditController],
  providers: [CreditService, DisputesService],
  exports: [CreditService],
})
export class CreditModule {}
