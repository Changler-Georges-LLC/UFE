import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { SpacesModule } from '../spaces/spaces.module';
import { SpendingModule } from '../spending/spending.module';
import { DebtsController } from './debts.controller';
import { DebtsService } from './debts.service';
import { ObligationsController } from './obligations.controller';
import { ObligationsService } from './obligations.service';

@Module({
  imports: [SpacesModule, SpendingModule, LedgerModule],
  controllers: [ObligationsController, DebtsController],
  providers: [ObligationsService, DebtsService],
})
export class ObligationsModule {}
