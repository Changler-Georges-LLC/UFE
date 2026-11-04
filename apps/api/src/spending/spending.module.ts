import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { SpendingController } from './spending.controller';
import { SpendingService } from './spending.service';

@Module({
  imports: [SpacesModule],
  controllers: [SpendingController],
  providers: [SpendingService],
})
export class SpendingModule {}
