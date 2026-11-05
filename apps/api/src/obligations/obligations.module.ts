import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { SpendingModule } from '../spending/spending.module';
import { ObligationsController } from './obligations.controller';
import { ObligationsService } from './obligations.service';

@Module({
  imports: [SpacesModule, SpendingModule],
  controllers: [ObligationsController],
  providers: [ObligationsService],
})
export class ObligationsModule {}
