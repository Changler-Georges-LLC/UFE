import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { AssetsController } from './assets.controller';
import { AssetsService } from './assets.service';
import { NetWorthController } from './net-worth.controller';
import { NetWorthService } from './net-worth.service';

@Module({
  imports: [SpacesModule],
  controllers: [AssetsController, NetWorthController],
  providers: [AssetsService, NetWorthService],
  exports: [AssetsService, NetWorthService],
})
export class AssetsModule {}
