import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { SpacesModule } from '../spaces/spaces.module';
import { SpendingModule } from '../spending/spending.module';
import { DebtsController } from './debts.controller';
import { DebtsService } from './debts.service';
import { InformalController } from './informal.controller';
import { InformalService } from './informal.service';
import { ObligationsController } from './obligations.controller';
import { ObligationsService } from './obligations.service';
import { SharesController } from './shares.controller';
import { SharesService } from './shares.service';

@Module({
  imports: [SpacesModule, SpendingModule, LedgerModule],
  controllers: [ObligationsController, DebtsController, InformalController, SharesController],
  providers: [ObligationsService, DebtsService, InformalService, SharesService],
})
export class ObligationsModule {}
