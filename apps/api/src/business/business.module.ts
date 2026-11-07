import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { PurchasesController } from './purchases.controller';
import { PurchasesService } from './purchases.service';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({
  imports: [SpacesModule],
  controllers: [SalesController, PurchasesController],
  providers: [SalesService, PurchasesService],
  exports: [SalesService, PurchasesService],
})
export class BusinessModule {}
