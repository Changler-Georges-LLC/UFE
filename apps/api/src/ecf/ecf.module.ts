import { Module } from '@nestjs/common';
import { RulesModule } from '../rules/rules.module';
import { SpacesModule } from '../spaces/spaces.module';
import { TaxProfileModule } from '../tax-profile/tax-profile.module';
import { EcfController, InternalEcfController } from './ecf.controller';
import { EcfService } from './ecf.service';
import { ENV, Env } from '../config/env';
import { EcfPartner, FakeEcfPartner, NoEcfPartner } from './partner';

/**
 * E19: e-CF. Until a partner is contracted (B-02) production has none and issues nothing; development and
 * tests use the stand-in. A real partner is added as its own ECF_PARTNER value.
 */
@Module({
  imports: [SpacesModule, TaxProfileModule, RulesModule],
  controllers: [EcfController, InternalEcfController],
  providers: [
    EcfService,
    {
      provide: EcfPartner,
      inject: [ENV],
      useFactory: (env: Env): EcfPartner => ((env.ECF_PARTNER ?? (env.NODE_ENV === 'production' ? 'none' : 'fake')) === 'fake' ? new FakeEcfPartner() : new NoEcfPartner()),
    },
  ],
  exports: [EcfService],
})
export class EcfModule {}
