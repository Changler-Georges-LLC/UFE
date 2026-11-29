import { Module } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { ZodValidationPipe } from 'nestjs-zod';
import { AuthModule } from './auth/auth.module';
import { BudgetsModule } from './budgets/budgets.module';
import { CoreModule } from './common/core.module';
import { CronModule } from './cron/cron.module';
import { AppExceptionFilter } from './common/errors';
import { DatabaseModule } from './db/database';
import { HealthController } from './health/health.controller';
import { AssetsModule } from './assets/assets.module';
import { FixedAssetsModule } from './fixed-assets/fixed-assets.module';
import { AccrualsModule } from './accruals/accruals.module';
import { FxModule } from './fx/fx.module';
import { DimensionsModule } from './dimensions/dimensions.module';
import { ConsolidationModule } from './consolidation/consolidation.module';
import { ForecastModule } from './forecast/forecast.module';
import { CombinedModule } from './combined/combined.module';
import { PositionModule } from './position/position.module';
import { ReviewModule } from './review/review.module';
import { AssistantModule } from './assistant/assistant.module';
import { BusinessModule } from './business/business.module';
import { PettyCashModule } from './business/petty-cash.module';
import { DocumentsModule } from './documents/documents.module';
import { ExportModule } from './export/export.module';
import { AuditModule } from './audit/audit.module';
import { DeletionModule } from './deletion/deletion.module';
import { CommercialModule } from './commercial/commercial.module';
import { GuidanceModule } from './guidance/guidance.module';
import { RulesModule } from './rules/rules.module';
import { CalendarModule } from './calendar/calendar.module';
import { PayrollModule } from './payroll/payroll.module';
import { TaxProfileModule } from './tax-profile/tax-profile.module';
import { EcfModule } from './ecf/ecf.module';
import { FeedbackModule } from './feedback/feedback.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ConnectionsModule } from './connections/connections.module';
import { CreditModule } from './credit/credit.module';
import { InsuranceModule } from './insurance/insurance.module';
import { RetirementModule } from './retirement/retirement.module';
import { ImportsModule } from './imports/imports.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { PeriodsModule } from './periods/periods.module';
import { GoalsModule } from './goals/goals.module';
import { HouseholdModule } from './household/household.module';
import { IncomeModule } from './income/income.module';
import { LedgerModule } from './ledger/ledger.module';
import { ObligationsModule } from './obligations/obligations.module';
import { RemindersModule } from './reminders/reminders.module';
import { SpacesModule } from './spaces/spaces.module';
import { SpendingModule } from './spending/spending.module';

@Module({
  imports: [CoreModule, DatabaseModule, AuthModule, SpacesModule, LedgerModule, IncomeModule, SpendingModule, BudgetsModule, ObligationsModule, RemindersModule, GoalsModule, AssetsModule, HouseholdModule, BusinessModule, PettyCashModule, PeriodsModule, OnboardingModule, ImportsModule, DocumentsModule, ExportModule, AuditModule, DeletionModule, GuidanceModule, RulesModule, CalendarModule, PayrollModule, TaxProfileModule, EcfModule, NotificationsModule, ConnectionsModule, CreditModule, InsuranceModule, RetirementModule, FixedAssetsModule, AccrualsModule, FxModule, DimensionsModule, ConsolidationModule, ForecastModule, CombinedModule, PositionModule, ReviewModule, AssistantModule, CommercialModule, FeedbackModule, CronModule],
  controllers: [HealthController],
  providers: [
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_FILTER, useClass: AppExceptionFilter },
  ],
})
export class AppModule {}
