import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { SpacesModule } from '../spaces/spaces.module';
import { AdvancesController } from './advances.controller';
import { AdvancesService } from './advances.service';

@Module({
  imports: [SpacesModule, LedgerModule],
  controllers: [AdvancesController],
  providers: [AdvancesService],
})
export class HouseholdModule {}
