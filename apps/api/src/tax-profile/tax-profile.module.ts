import { Module } from '@nestjs/common';
import { RulesModule } from '../rules/rules.module';
import { SpacesModule } from '../spaces/spaces.module';
import { TaxProfileController } from './tax-profile.controller';
import { TaxProfileService } from './tax-profile.service';

/** E16: tax profile and applicability — a category the taxpayer stated and can defend. */
@Module({
  imports: [SpacesModule, RulesModule],
  controllers: [TaxProfileController],
  providers: [TaxProfileService],
  exports: [TaxProfileService],
})
export class TaxProfileModule {}
