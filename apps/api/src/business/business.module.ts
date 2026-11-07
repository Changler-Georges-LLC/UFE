import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { ControlsController } from './controls.controller';
import { ControlsService } from './controls.service';
import { PurchasesController } from './purchases.controller';
import { PurchasesService } from './purchases.service';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({
  imports: [SpacesModule],
  controllers: [SalesController, PurchasesController, ControlsController],
  providers: [SalesService, PurchasesService, ControlsService],
  exports: [SalesService, PurchasesService],
})
export class BusinessModule {}
