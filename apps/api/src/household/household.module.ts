import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { SpacesModule } from '../spaces/spaces.module';
import { AdvancesController } from './advances.controller';
import { AdvancesService } from './advances.service';
import { ContributionsController } from './contributions.controller';
import { ContributionsService } from './contributions.service';

@Module({
  imports: [SpacesModule, LedgerModule],
  controllers: [AdvancesController, ContributionsController],
  providers: [AdvancesService, ContributionsService],
})
export class HouseholdModule {}
