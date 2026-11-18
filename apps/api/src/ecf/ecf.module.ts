import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { TaxProfileModule } from '../tax-profile/tax-profile.module';
import { EcfController } from './ecf.controller';
import { EcfService } from './ecf.service';
import { EcfPartner, FakeEcfPartner } from './partner';

/** E19: e-CF. The partner is a stand-in until one is contracted (B-02); swapping it touches only this line. */
@Module({
  imports: [SpacesModule, TaxProfileModule],
  controllers: [EcfController],
  providers: [EcfService, { provide: EcfPartner, useClass: FakeEcfPartner }],
  exports: [EcfService],
})
export class EcfModule {}
