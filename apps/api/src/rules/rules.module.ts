import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { SpacesModule } from '../spaces/spaces.module';
import { RuleFiguresService } from './rule-figures.service';
import { RuleIncidentsService } from './rule-incidents.service';
import { RuleFiguresController, RuleIncidentsController, RulesController, RulesEditorController } from './rules.controller';
import { RulesService } from './rules.service';

/** E21: rule sets and their sources (US-101), signatures (US-102), and the figures drawn from them with their corrections (US-103). */
@Module({
  imports: [SpacesModule, NotificationsModule],
  controllers: [RulesController, RulesEditorController, RuleIncidentsController, RuleFiguresController],
  providers: [RulesService, RuleFiguresService, RuleIncidentsService],
  exports: [RulesService, RuleFiguresService],
})
export class RulesModule {}
