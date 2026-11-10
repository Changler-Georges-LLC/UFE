import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { ConsolidationController } from './consolidation.controller';
import { ConsolidationService } from './consolidation.service';

/** E28 / US-124: consolidations — a report over businesses, never a ledger of its own. */
@Module({
  imports: [SpacesModule],
  controllers: [ConsolidationController],
  providers: [ConsolidationService],
})
export class ConsolidationModule {}
