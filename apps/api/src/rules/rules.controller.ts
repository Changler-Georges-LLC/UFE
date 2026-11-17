import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { RULE_DOMAINS, SOURCE_CONFIDENCES } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { Public } from '../auth/session.guard';
import { assertInternalToken } from '../common/internal-token';
import { ENV, Env } from '../config/env';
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
    @Inject(ENV) private readonly env: Env,
  ) {}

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
