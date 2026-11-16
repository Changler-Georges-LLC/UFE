import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MailModule } from '../mail/mail-queue';
import { SpacesModule } from '../spaces/spaces.module';
import { CatalogueService } from './catalogue.service';
import { EntitlementGuard } from './entitlement.guard';
import { EntitlementsService } from './entitlements.service';
import { BillingController, CommercialEventsController, ConversionController, PlansController, SpacePlanController, SubscriptionController } from './plans.controller';
import { CommercialEventsService } from './events.service';
import { ConversionService } from './conversion.service';
import { BillingService } from './billing.service';
import { DowngradeService } from './downgrade.service';
import { FakePaymentProvider, NoPaymentProvider, PaymentProvider } from './payment-provider';
import { ENV, Env } from '../config/env';
import { CheckoutService } from './checkout.service';

/** E14: plans, trials and the entitlement gate. Global, so any service can start a trial. */
@Global()
@Module({
  imports: [SpacesModule, MailModule],
  controllers: [PlansController, SpacePlanController, SubscriptionController, BillingController, CommercialEventsController, ConversionController],
  providers: [
    CatalogueService,
    EntitlementsService,
    CheckoutService,
    BillingService,
    DowngradeService,
    CommercialEventsService,
    ConversionService,
    // US-076: a pretend provider in development and tests; in production, none until a real one is chosen.
    { provide: PaymentProvider, inject: [ENV], useFactory: (env: Env) => ((env.PAYMENT_PROVIDER ?? (env.NODE_ENV === 'production' ? 'none' : 'fake')) === 'fake' ? new FakePaymentProvider() : new NoPaymentProvider()) }, { provide: APP_GUARD, useClass: EntitlementGuard }],
  exports: [EntitlementsService, BillingService],
})
export class CommercialModule {}
