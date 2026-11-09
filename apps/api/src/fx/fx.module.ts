import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { FxController } from './fx.controller';
import { FxService } from './fx.service';

/** E27 / US-120: revaluing foreign balances at close. */
@Module({
  imports: [SpacesModule],
  controllers: [FxController],
  providers: [FxService],
})
export class FxModule {}
