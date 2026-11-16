import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/assets.module';
import { InsuranceModule } from '../insurance/insurance.module';
import { SpacesModule } from '../spaces/spaces.module';
import { PositionController } from './position.controller';
import { PositionService } from './position.service';

/** E30 / US-129: the complete position — read from what is kept, never stored, never graded. */
@Module({
  imports: [SpacesModule, AssetsModule, InsuranceModule],
  controllers: [PositionController],
  providers: [PositionService],
  exports: [PositionService],
})
export class PositionModule {}
