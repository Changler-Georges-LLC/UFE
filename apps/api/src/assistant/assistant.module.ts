import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/assets.module';
import { ENV, Env } from '../config/env';
import { GuidanceModule } from '../guidance/guidance.module';
import { LedgerModule } from '../ledger/ledger.module';
import { PositionModule } from '../position/position.module';
import { SpacesModule } from '../spaces/spaces.module';
import { AssistantController } from './assistant.controller';
import { ClaudeAssistantModel } from './claude.model';
import { DraftsService } from './drafts.service';
import { ExplainService } from './explain.service';
import { RulesService } from './rules.service';
import { InteractionLog } from './interaction-log';
import { AssistantModel, FakeAssistantModel, NoAssistantModel } from './model';

/** Which model answers: Claude with a key; the scripted fake in tests; otherwise none — and it says so. */
export function assistantModelFor(env: Env): AssistantModel {
  const provider = env.ASSISTANT_PROVIDER ?? (env.ANTHROPIC_API_KEY ? 'claude' : env.NODE_ENV === 'test' ? 'fake' : 'none');
  if (provider === 'claude' && env.ANTHROPIC_API_KEY) return new ClaudeAssistantModel(env.ANTHROPIC_API_KEY);
  if (provider === 'fake') return new FakeAssistantModel();
  return new NoAssistantModel();
}

/**
 * E32: the assistant. It imports only services that read — net worth, the position, an account's
 * lines — and writes nothing but its own interaction log (FR-314, FR-317).
 */
@Module({
  imports: [SpacesModule, AssetsModule, PositionModule, LedgerModule, GuidanceModule],
  controllers: [AssistantController],
  providers: [{ provide: AssistantModel, inject: [ENV], useFactory: assistantModelFor }, ExplainService, RulesService, DraftsService, InteractionLog],
  exports: [AssistantModel],
})
export class AssistantModule {}
