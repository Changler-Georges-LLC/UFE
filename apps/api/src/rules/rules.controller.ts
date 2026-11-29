import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CALCULABLE_DOMAINS, RULE_DOMAINS, SOURCE_CONFIDENCES } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession, Public } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { assertInternalToken } from '../common/internal-token';
import { ENV, Env } from '../config/env';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import type { IncidentView } from './incident-view';
import { RuleFiguresService, RuleFigureView } from './rule-figures.service';
import { RuleIncidentsService } from './rule-incidents.service';
import { RulesService, RuleSetView } from './rules.service';

const Text = (max: number) => z.string().trim().min(1).max(max);
const RuleSetSchema = z.object({
  domain: z.enum(RULE_DOMAINS),
  title: Text(160),
  effectiveFrom: z.iso.date(),
  effectiveTo: z.iso.date().nullable(),
  values: z.record(z.string(), z.unknown()),
  limitations: Text(1200),
  reviewDueOn: z.iso.date(),
});
class RuleSetDto extends createZodDto(RuleSetSchema) {}
const SourceSchema = z.object({
  factKey: Text(60),
  fact: Text(600),
  authority: Text(160),
  documentRef: Text(300),
  url: z.url().nullable(),
  retrievedOn: z.iso.date(),
  confidence: z.enum(SOURCE_CONFIDENCES),
});
class SourceDto extends createZodDto(SourceSchema) {}
const ReviewSchema = z.object({
  reviewerName: Text(120),
  reviewerCredential: Text(200),
  scope: z.string().trim().min(20).max(2000),
  factKeys: z.array(Text(60)).min(1).max(20),
  reviewedOn: z.iso.date(),
  reviewDueOn: z.iso.date(),
});
class ReviewDto extends createZodDto(ReviewSchema) {}
const WithdrawSchema = z.object({ reason: z.string().trim().min(10).max(600) });
class WithdrawDto extends createZodDto(WithdrawSchema) {}
const ListQuery = z.object({ domain: z.enum(RULE_DOMAINS).optional() });
class ListQueryDto extends createZodDto(ListQuery) {}
const FigureSchema = z.object({
  domain: z.enum(CALCULABLE_DOMAINS),
  day: z.iso.date(),
  inputs: z.object({
    amountMinor: z.string().regex(/^(0|[1-9][0-9]{0,14})$/, 'A whole number of minor units, as a string'),
    rate: z.enum(['general', 'reduced']).optional(),
  }),
});
class FigureDto extends createZodDto(FigureSchema) {}
const OpenIncidentSchema = z.object({ defect: z.string().trim().min(20).max(2000) });
class OpenIncidentDto extends createZodDto(OpenIncidentSchema) {}
const AssessSchema = z.object({ assessment: z.string().trim().min(20).max(4000), confirmed: z.boolean() });
class AssessDto extends createZodDto(AssessSchema) {}
const CorrectSchema = z.object({ correctionSetId: z.uuid() });
class CorrectDto extends createZodDto(CorrectSchema) {}
const ReviewNoteSchema = z.object({ review: z.string().trim().min(20).max(4000) });
class ReviewNoteDto extends createZodDto(ReviewNoteSchema) {}
const Id = new ParseUUIDPipe({ version: '4' });

/** US-101: the rule sets and their sources, open to anyone — every figure can be traced to where it came from. */
@Controller('rule-sets')
export class RulesController {
  constructor(private readonly rules: RulesService) {}

  @Public()
  @Get()
  async list(@Query() q: ListQueryDto): Promise<{ ruleSets: RuleSetView[] }> {
    return { ruleSets: await this.rules.list(q.domain) };
  }

  @Public()
  @Get(':id')
  async read(@Param('id', Id) id: string): Promise<{ ruleSet: RuleSetView }> {
    return { ruleSet: await this.rules.read(id) };
  }
}

/** US-101: writing, citing, activating and withdrawing rule sets — for their editors, behind the internal token. */
@Controller('internal/rule-sets')
export class RulesEditorController {
  constructor(
    private readonly rules: RulesService,
    private readonly incidents: RuleIncidentsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** US-103 / FR-224: open an incident — which contains the rule set at once, without a release. */
  @Public()
  @Post(':id/incidents')
  @HttpCode(HttpStatus.CREATED)
  async open(@Headers('x-internal-token') token: string | undefined, @Param('id', Id) id: string, @Body() body: OpenIncidentDto): Promise<{ incident: IncidentView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { incident: await this.incidents.open(id, body.defect) };
  }

  @Public()
  @Get()
  async all(@Headers('x-internal-token') token: string | undefined): Promise<{ ruleSets: RuleSetView[] }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { ruleSets: await this.rules.all() };
  }

  @Public()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async draft(@Headers('x-internal-token') token: string | undefined, @Body() body: RuleSetDto): Promise<{ ruleSet: RuleSetView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { ruleSet: await this.rules.draft(body) };
  }

  @Public()
  @Post(':id/sources')
  @HttpCode(HttpStatus.CREATED)
  async source(@Headers('x-internal-token') token: string | undefined, @Param('id', Id) id: string, @Body() body: SourceDto): Promise<{ ruleSet: RuleSetView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { ruleSet: await this.rules.addSource(id, body) };
  }

  @Public()
  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  async activate(@Headers('x-internal-token') token: string | undefined, @Param('id', Id) id: string): Promise<{ ruleSet: RuleSetView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { ruleSet: await this.rules.activate(id) };
  }

  /** US-102: a reviewer's signature, entered for them by the editors. */
  @Public()
  @Post(':id/reviews')
  @HttpCode(HttpStatus.CREATED)
  async sign(@Headers('x-internal-token') token: string | undefined, @Param('id', Id) id: string, @Body() body: ReviewDto): Promise<{ ruleSet: RuleSetView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { ruleSet: await this.rules.sign(id, body) };
  }

  @Public()
  @Post(':id/withdraw')
  @HttpCode(HttpStatus.OK)
  async withdraw(@Headers('x-internal-token') token: string | undefined, @Param('id', Id) id: string, @Body() body: WithdrawDto): Promise<{ ruleSet: RuleSetView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { ruleSet: await this.rules.withdraw(id, body.reason) };
  }
}

/** US-103 / FR-224: the remediation protocol's later steps, for the rule editors behind the internal token. */
@Controller('internal/rule-incidents')
export class RuleIncidentsController {
  constructor(
    private readonly incidents: RuleIncidentsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Get()
  async all(@Headers('x-internal-token') token: string | undefined): Promise<{ incidents: IncidentView[] }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { incidents: await this.incidents.all() };
  }

  @Public()
  @Post(':id/assess')
  @HttpCode(HttpStatus.OK)
  async assess(@Headers('x-internal-token') token: string | undefined, @Param('id', Id) id: string, @Body() body: AssessDto): Promise<{ incident: IncidentView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { incident: await this.incidents.assess(id, body) };
  }

  @Public()
  @Post(':id/notify')
  @HttpCode(HttpStatus.OK)
  async notify(@Headers('x-internal-token') token: string | undefined, @Param('id', Id) id: string): Promise<{ incident: IncidentView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { incident: await this.incidents.notify(id) };
  }

  @Public()
  @Post(':id/correct')
  @HttpCode(HttpStatus.OK)
  async correct(@Headers('x-internal-token') token: string | undefined, @Param('id', Id) id: string, @Body() body: CorrectDto): Promise<{ incident: IncidentView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { incident: await this.incidents.correct(id, body.correctionSetId) };
  }

  @Public()
  @Post(':id/review')
  @HttpCode(HttpStatus.OK)
  async review(@Headers('x-internal-token') token: string | undefined, @Param('id', Id) id: string, @Body() body: ReviewNoteDto): Promise<{ incident: IncidentView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { incident: await this.incidents.review(id, body.review) };
  }
}

/** US-103: a space's compliance figures — drawn from the rule set in force, kept as posted, labelled for what came after. */
@Controller('spaces/:id/rule-figures')
export class RuleFiguresController {
  constructor(private readonly figures: RuleFiguresService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Id) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: FigureDto,
  ): Promise<{ figure: RuleFigureView }> {
    return { figure: await this.figures.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string): Promise<{ figures: RuleFigureView[] }> {
    return { figures: await this.figures.list(auth.user.id, spaceId) };
  }

  @Get(':figureId')
  async get(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('figureId', Id) figureId: string): Promise<{ figure: RuleFigureView }> {
    return { figure: await this.figures.get(auth.user.id, spaceId, figureId) };
  }

  /** AC-21.3: reproduce a past figure from the exact rule set it came from. */
  @Get(':figureId/replay')
  async replay(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Id) spaceId: string,
    @Param('figureId', Id) figureId: string,
  ): Promise<{ figure: RuleFigureView; reproduced: Record<string, string>; matches: boolean }> {
    return this.figures.replay(auth.user.id, spaceId, figureId);
  }
}
