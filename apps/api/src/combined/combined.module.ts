import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/assets.module';
import { SpacesModule } from '../spaces/spaces.module';
import { CombinedController } from './combined.controller';
import { CombinedService } from './combined.service';

/** E30: views over several of a person's spaces at once — computed, never stored. */
@Module({
  imports: [SpacesModule, AssetsModule],
  controllers: [CombinedController],
  providers: [CombinedService],
})
export class CombinedModule {}
