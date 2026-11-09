import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { CreditController } from './credit.controller';
import { CreditService } from './credit.service';

/** E25: credit, insurance and retirement records — organised, explained, never opined on. */
@Module({
  imports: [SpacesModule],
  controllers: [CreditController],
  providers: [CreditService],
  exports: [CreditService],
})
export class CreditModule {}
