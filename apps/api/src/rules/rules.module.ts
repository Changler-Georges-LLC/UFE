import { Module } from '@nestjs/common';
import { RulesController, RulesEditorController } from './rules.controller';
import { RulesService } from './rules.service';

/** E21: rule sets and their sources (US-101) — every compliance figure is drawn from here. */
@Module({
  controllers: [RulesController, RulesEditorController],
  providers: [RulesService],
  exports: [RulesService],
})
export class RulesModule {}
