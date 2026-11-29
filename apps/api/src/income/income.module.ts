import { Module } from '@nestjs/common';
import { RulesModule } from '../rules/rules.module';
import { SpacesModule } from '../spaces/spaces.module';
import { ExpectedIncomeService } from './expected.service';
import { ExpectedIncomeController, IncomeController, IncomeRecordsController } from './income.controller';
import { IncomeService } from './income.service';
import { PayslipsService } from './payslips.service';

@Module({
  imports: [SpacesModule, RulesModule],
  controllers: [IncomeController, IncomeRecordsController, ExpectedIncomeController],
  providers: [PayslipsService, IncomeService, ExpectedIncomeService],
  exports: [ExpectedIncomeService],
})
export class IncomeModule {}
