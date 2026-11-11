import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { EXPLAINABLE_FIGURES, LOCALES } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import type { Disclosure } from './disclosure';
import { DraftResult, DraftsService, DraftView } from './drafts.service';
import { ExplainService, ExplainView } from './explain.service';
import { RuleAnswerView, RulesService } from './rules.service';

export const ExplainSchema = z
  .object({ figure: z.enum(EXPLAINABLE_FIGURES), accountId: z.uuid().optional(), locale: z.enum(LOCALES) })
  .strict();
export class ExplainDto extends createZodDto(ExplainSchema) {}

export const AskSchema = z.object({ question: z.string().trim().min(3).max(500), locale: z.enum(LOCALES) }).strict();
export class AskDto extends createZodDto(AskSchema) {}

export const DraftSchema = z.object({ text: z.string().trim().min(3).max(300), locale: z.enum(LOCALES) }).strict();
export class DraftDto extends createZodDto(DraftSchema) {}
export const ConvertedSchema = z.object({ spendId: z.uuid() }).strict();
export class ConvertedDto extends createZodDto(ConvertedSchema) {}
const DraftId = new ParseUUIDPipe({ version: '4' });

const SpaceId = new ParseUUIDPipe({ version: '4' });

/**
 * E32: the assistant's routes. AC-32.4: there is no route here that takes a figure from the model, or
 * asks it to compute one — it explains figures the product has already worked out.
 */
@Controller()
export class AssistantController {
  constructor(
    private readonly explainer: ExplainService,
    private readonly rules: RulesService,
    private readonly drafts: DraftsService,
  ) {}

  /** FR-316: what the assistant is, what it sees and what it cannot do — shown before anything else. */
  @Get('assistant')
  about(): { disclosure: Disclosure } {
    return { disclosure: this.explainer.disclosure() };
  }

  /** US-132: a figure explained in plain words, with the records behind it. */
  @Post('spaces/:id/assistant/explanations')
  @HttpCode(HttpStatus.OK)
  async explain(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: ExplainDto): Promise<ExplainView> {
    return this.explainer.explain(auth.user.id, spaceId, body);
  }

  /** US-133: a rule question — answered from reviewed guidance and cited, or refused with the official channel. */
  @Post('spaces/:id/assistant/rule-answers')
  @HttpCode(HttpStatus.OK)
  async ask(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: AskDto): Promise<RuleAnswerView> {
    return this.rules.ask(auth.user.id, spaceId, body);
  }

  /** US-134: a purchase drafted from the person's own words — a draft for them to check, never recorded here. */
  @Post('spaces/:id/assistant/drafts')
  @HttpCode(HttpStatus.OK)
  async draft(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: DraftDto): Promise<DraftResult> {
    return this.drafts.draft(auth.user.id, spaceId, body);
  }

  @Get('spaces/:id/assistant/drafts')
  async pending(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ drafts: DraftView[] }> {
    return { drafts: await this.drafts.pending(auth.user.id, spaceId) };
  }

  /** FR-312: the person recorded it through the ordinary form; this notes which purchase it became. */
  @Post('spaces/:id/assistant/drafts/:draftId/converted')
  @HttpCode(HttpStatus.OK)
  async converted(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('draftId', DraftId) draftId: string, @Body() body: ConvertedDto): Promise<{ draft: DraftView }> {
    return { draft: await this.drafts.converted(auth.user.id, spaceId, draftId, body.spendId) };
  }

  @Post('spaces/:id/assistant/drafts/:draftId/discard')
  @HttpCode(HttpStatus.OK)
  async discard(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('draftId', DraftId) draftId: string): Promise<{ draft: DraftView }> {
    return { draft: await this.drafts.discard(auth.user.id, spaceId, draftId) };
  }
}
