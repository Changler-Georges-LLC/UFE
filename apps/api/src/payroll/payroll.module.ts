import { Module } from '@nestjs/common';
import { RulesModule } from '../rules/rules.module';
import { SpacesModule } from '../spaces/spaces.module';
import { ContributionsService } from './contributions.service';
import { PayrollController } from './payroll.controller';
import { PayrollService } from './payroll.service';

/** E20: payroll and social protection — employees, runs, and payslips that name their rules. */
@Module({
  imports: [SpacesModule, RulesModule],
  controllers: [PayrollController],
  providers: [PayrollService, ContributionsService],
  exports: [PayrollService],
})
export class PayrollModule {}
