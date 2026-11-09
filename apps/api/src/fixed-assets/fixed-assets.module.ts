import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { FixedAssetsController } from './fixed-assets.controller';
import { FixedAssetsService } from './fixed-assets.service';

/** E27 / US-118: the asset register and its depreciation. */
@Module({
  imports: [SpacesModule],
  controllers: [FixedAssetsController],
  providers: [FixedAssetsService],
})
export class FixedAssetsModule {}
