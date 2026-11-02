import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { LedgerController } from './ledger.controller';
import { AccountsService } from './accounts.service';
import { DrillDownService } from './drilldown.service';
import { LedgerService } from './ledger.service';

@Module({
  imports: [SpacesModule],
  controllers: [LedgerController],
  providers: [LedgerService, DrillDownService, AccountsService],
})
export class LedgerModule {}
