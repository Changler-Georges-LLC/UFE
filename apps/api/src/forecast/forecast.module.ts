import { Module } from '@nestjs/common';
import { IncomeModule } from '../income/income.module';
import { SpacesModule } from '../spaces/spaces.module';
import { ForecastController, ScenariosController } from './forecast.controller';
import { ScenariosService } from './scenarios.service';
import { ForecastService } from './forecast.service';

/** E29: projections, always beside their baseline. */
@Module({
  imports: [SpacesModule, IncomeModule],
  controllers: [ForecastController, ScenariosController],
  providers: [ForecastService, ScenariosService],
})
export class ForecastModule {}
