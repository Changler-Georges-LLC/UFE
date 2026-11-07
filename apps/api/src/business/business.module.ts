import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({
  imports: [SpacesModule],
  controllers: [SalesController],
  providers: [SalesService],
  exports: [SalesService],
})
export class BusinessModule {}
