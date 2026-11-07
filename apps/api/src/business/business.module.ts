import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { ControlsController } from './controls.controller';
import { ControlsService } from './controls.service';
import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { PurchasesController } from './purchases.controller';
import { PurchasesService } from './purchases.service';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({
  imports: [SpacesModule],
  controllers: [SalesController, PurchasesController, ControlsController, InventoryController],
  providers: [SalesService, PurchasesService, ControlsService, InventoryService],
  exports: [SalesService, PurchasesService],
})
export class BusinessModule {}
