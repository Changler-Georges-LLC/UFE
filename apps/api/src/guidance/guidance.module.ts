import { Module } from '@nestjs/common';
import { GuidanceController, GuidanceEditorController } from './guidance.controller';
import { GuidanceService } from './guidance.service';

/** E15: guidance (US-081) — explained, sourced, reviewed, and dated. */
@Module({
  controllers: [GuidanceController, GuidanceEditorController],
  providers: [GuidanceService],
  exports: [GuidanceService],
})
export class GuidanceModule {}
