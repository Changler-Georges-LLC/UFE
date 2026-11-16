import { Module } from '@nestjs/common';
import { BusinessModule } from '../business/business.module';
import { SpacesModule } from '../spaces/spaces.module';
import { LedgerController } from './ledger.controller';
import { AccountsService } from './accounts.service';
import { AvailableMoneyService } from './available-money.service';
import { CashCountService } from './cash-count.service';
import { CategoriesService } from './categories.service';
import { DrillDownService } from './drilldown.service';
import { LedgerService } from './ledger.service';

@Module({
  imports: [SpacesModule, BusinessModule],
  controllers: [LedgerController],
  providers: [LedgerService, DrillDownService, AccountsService, CashCountService, AvailableMoneyService, CategoriesService],
  exports: [AccountsService, DrillDownService],
})
export class LedgerModule {}
