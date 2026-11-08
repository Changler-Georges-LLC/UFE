import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { Public } from '../auth/session.guard';
import { assertInternalToken } from '../common/internal-token';
import { ENV, Env } from '../config/env';
import { GUIDANCE_AUDIENCES, GUIDANCE_CATEGORIES } from '../db/schema';
import { GuidanceService, GuidanceView } from './guidance.service';

const Text = (max: number) => z.string().trim().min(1).max(max);
const GuidanceSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{3,60}$/),
  category: z.enum(GUIDANCE_CATEGORIES),
  audiences: z.array(z.enum(GUIDANCE_AUDIENCES)).min(1),
  title: Text(120),
  summary: Text(600),
  institution: z.object({ name: Text(120), url: z.url().nullable() }),
  documents: z.array(Text(200)).max(20),
  steps: z.array(Text(400)).min(1).max(20),
  limitations: Text(600),
  sources: z.array(z.object({ title: Text(160), url: z.url() })).max(10),
});
class GuidanceDto extends createZodDto(GuidanceSchema) {}
const PublishSchema = z.object({ reviewerName: z.string().max(120), reviewerRole: z.string().max(120).optional(), verifiedOn: z.iso.date(), reviewDue: z.iso.date() });
class PublishDto extends createZodDto(PublishSchema) {}
const ListQuery = z.object({ audience: z.enum(GUIDANCE_AUDIENCES).optional() });
class ListQueryDto extends createZodDto(ListQuery) {}

/** US-081: published guidance, for anyone — it explains, it does not advise. */
@Controller('guidance')
export class GuidanceController {
  constructor(private readonly guidance: GuidanceService) {}

  @Public()
  @Get()
  async list(@Query() q: ListQueryDto): Promise<{ guidance: GuidanceView[] }> {
    return { guidance: await this.guidance.list(q.audience) };
  }

  @Public()
  @Get(':slug')
  async read(@Param('slug') slug: string): Promise<{ guidance: GuidanceView }> {
    return { guidance: await this.guidance.read(slug) };
  }
}

/** US-081 / FR-167: writing and publishing guidance — for its editors, behind the internal token. */
@Controller('internal/guidance')
export class GuidanceEditorController {
  constructor(
    private readonly guidance: GuidanceService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Get()
  async all(@Headers('x-internal-token') token: string | undefined): Promise<{ guidance: GuidanceView[] }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { guidance: await this.guidance.all() };
  }

  @Public()
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async draft(@Headers('x-internal-token') token: string | undefined, @Body() body: GuidanceDto): Promise<{ guidance: GuidanceView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { guidance: await this.guidance.draft(body) };
  }

  @Public()
  @Put(':gid')
  async edit(@Headers('x-internal-token') token: string | undefined, @Param('gid', new ParseUUIDPipe({ version: '4' })) id: string, @Body() body: GuidanceDto): Promise<{ guidance: GuidanceView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { guidance: await this.guidance.edit(id, body) };
  }

  @Public()
  @Post(':gid/publish')
  @HttpCode(HttpStatus.OK)
  async publish(@Headers('x-internal-token') token: string | undefined, @Param('gid', new ParseUUIDPipe({ version: '4' })) id: string, @Body() body: PublishDto): Promise<{ guidance: GuidanceView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { guidance: await this.guidance.publish(id, body) };
  }

  @Public()
  @Post(':gid/withdraw')
  @HttpCode(HttpStatus.OK)
  async withdraw(@Headers('x-internal-token') token: string | undefined, @Param('gid', new ParseUUIDPipe({ version: '4' })) id: string): Promise<{ guidance: GuidanceView }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { guidance: await this.guidance.withdraw(id) };
  }
}
