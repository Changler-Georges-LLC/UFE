import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { IncomeController, IncomeRecordsController } from './income.controller';
import { IncomeService } from './income.service';
import { PayslipsService } from './payslips.service';

@Module({
  imports: [SpacesModule],
  controllers: [IncomeController, IncomeRecordsController],
  providers: [PayslipsService, IncomeService],
})
export class IncomeModule {}
