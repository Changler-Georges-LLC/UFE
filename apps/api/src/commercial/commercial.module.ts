import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MailModule } from '../mail/mail-queue';
import { SpacesModule } from '../spaces/spaces.module';
import { CatalogueService } from './catalogue.service';
import { EntitlementGuard } from './entitlement.guard';
import { EntitlementsService } from './entitlements.service';
import { PlansController, SpacePlanController, SubscriptionController } from './plans.controller';
import { CheckoutService } from './checkout.service';

/** E14: plans, trials and the entitlement gate. Global, so any service can start a trial. */
@Global()
@Module({
  imports: [SpacesModule, MailModule],
  controllers: [PlansController, SpacePlanController, SubscriptionController],
  providers: [CatalogueService, EntitlementsService, CheckoutService, { provide: APP_GUARD, useClass: EntitlementGuard }],
  exports: [EntitlementsService],
})
export class CommercialModule {}
