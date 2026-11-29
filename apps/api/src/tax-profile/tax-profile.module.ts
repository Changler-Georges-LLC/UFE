import { Module } from '@nestjs/common';
import { CalendarModule } from '../calendar/calendar.module';
import { RulesModule } from '../rules/rules.module';
import { SpacesModule } from '../spaces/spaces.module';
import { TaxProfileController } from './tax-profile.controller';
import { DeclarationDraftsService } from './declaration-drafts.service';
import { TaxClaimsService } from './tax-claims.service';
import { TaxEstimateService } from './tax-estimate.service';
import { TaxCalendarService } from './tax-calendar.service';
import { TaxProfileService } from './tax-profile.service';

/** E16: tax profile and applicability — a category the taxpayer stated and can defend. */
@Module({
  imports: [SpacesModule, RulesModule, CalendarModule],
  controllers: [TaxProfileController],
  providers: [TaxProfileService, TaxCalendarService, TaxEstimateService, DeclarationDraftsService, TaxClaimsService],
  exports: [TaxProfileService],
})
export class TaxProfileModule {}
