import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { ControlsController } from './controls.controller';
import { ControlsService } from './controls.service';
import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationService } from './reconciliation.service';
import { TillController } from './till.controller';
import { TillService } from './till.service';
import { LandedCostController } from './landed-cost.controller';
import { LandedCostService } from './landed-cost.service';
import { ValuationController } from './valuation.controller';
import { ValuationService } from './valuation.service';
import { PurchasesController } from './purchases.controller';
import { PurchasesService } from './purchases.service';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({
  imports: [SpacesModule],
  controllers: [SalesController, PurchasesController, ControlsController, InventoryController, ReconciliationController, TillController, ValuationController, LandedCostController],
  providers: [SalesService, PurchasesService, ControlsService, InventoryService, ReconciliationService, TillService, ValuationService, LandedCostService],
  exports: [SalesService, PurchasesService, ReconciliationService],
})
export class BusinessModule {}
