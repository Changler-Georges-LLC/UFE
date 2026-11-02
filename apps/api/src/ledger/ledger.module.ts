import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { LedgerController } from './ledger.controller';
import { AccountsService } from './accounts.service';
import { CashCountService } from './cash-count.service';
import { DrillDownService } from './drilldown.service';
import { LedgerService } from './ledger.service';

@Module({
  imports: [SpacesModule],
  controllers: [LedgerController],
  providers: [LedgerService, DrillDownService, AccountsService, CashCountService],
})
export class LedgerModule {}
