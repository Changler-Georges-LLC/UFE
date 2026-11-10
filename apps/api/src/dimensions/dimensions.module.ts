import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { DimensionsController } from './dimensions.controller';
import { DimensionsService } from './dimensions.service';

/** E27 / US-121: cost centres, projects and commitments. */
@Module({
  imports: [SpacesModule],
  controllers: [DimensionsController],
  providers: [DimensionsService],
})
export class DimensionsModule {}
