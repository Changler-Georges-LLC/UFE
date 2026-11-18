import { DgiiFormatsController } from './dgii-formats.controller';
import { DgiiFormatsService } from './dgii-formats.service';
import { TaxProfileModule } from '../tax-profile/tax-profile.module';
import { Module } from '@nestjs/common';
import { RulesModule } from '../rules/rules.module';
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
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';
import { LandedCostService } from './landed-cost.service';
import { ValuationController } from './valuation.controller';
import { ValuationService } from './valuation.service';
import { PurchasesController } from './purchases.controller';
import { PurchasesService } from './purchases.service';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({
  imports: [SpacesModule, RulesModule, TaxProfileModule],
  controllers: [DgiiFormatsController, SalesController, PurchasesController, ControlsController, InventoryController, ReconciliationController, TillController, ValuationController, LandedCostController, LocationsController],
  providers: [DgiiFormatsService, SalesService, PurchasesService, ControlsService, InventoryService, ReconciliationService, TillService, ValuationService, LandedCostService, LocationsService],
  exports: [SalesService, PurchasesService, ReconciliationService],
})
export class BusinessModule {}
