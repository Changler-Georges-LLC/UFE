import { Module } from '@nestjs/common';
import { IncomeModule } from '../income/income.module';
import { SpacesModule } from '../spaces/spaces.module';
import { ForecastController } from './forecast.controller';
import { ForecastService } from './forecast.service';

/** E29: projections, always beside their baseline. */
@Module({
  imports: [SpacesModule, IncomeModule],
  controllers: [ForecastController],
  providers: [ForecastService],
})
export class ForecastModule {}
