import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { IncomeController } from './income.controller';
import { PayslipsService } from './payslips.service';

@Module({
  imports: [SpacesModule],
  controllers: [IncomeController],
  providers: [PayslipsService],
})
export class IncomeModule {}
