import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { CONFLICT_DECISIONS, CONNECTION_MONTHS, CONNECTION_SCOPES, DEFAULT_CONNECTION_MONTHS, USER_REVOKE_REASONS } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession, Public } from '../auth/session.guard';
import { assertInternalToken } from '../common/internal-token';
import { AppError } from '../common/errors';
import { ENV, Env } from '../config/env';
import type { ActiveSession } from '../auth/session.service';
import type { ProviderInfo } from './connection-provider';
import { ConnectionsService, ConnectionView, ConsentNotice, ProviderBalance } from './connections.service';
import { Comparison, ProvenanceService, ProviderTransaction } from './provenance.service';

const months = z.coerce
  .number()
  .int()
  .refine((n): n is (typeof CONNECTION_MONTHS)[number] => (CONNECTION_MONTHS as readonly number[]).includes(n), 'months must be 1, 3, 6 or 12')
  .default(DEFAULT_CONNECTION_MONTHS);

const NoticeQuerySchema = z.object({
  provider: z.string().min(1),
  /** Comma-separated, as a link carries it. */
  scopes: z
    .string()
    .default('')
    .transform((s) => s.split(',').filter(Boolean))
    .pipe(z.array(z.enum(CONNECTION_SCOPES))),
  months,
});
class NoticeQueryDto extends createZodDto(NoticeQuerySchema) {}

/** AC-22.1: no scope list, no connection — the space is the route itself. */
const ConnectSchema = z.object({
  provider: z.string().min(1),
  scopes: z.array(z.enum(CONNECTION_SCOPES)).min(1),
  months,
  noticeVersion: z.string().min(1),
  accepted: z.literal(true),
});
class ConnectDto extends createZodDto(ConnectSchema) {}

const RevokeSchema = z.object({ reason: z.enum(USER_REVOKE_REASONS).nullable().default(null) });
class RevokeDto extends createZodDto(RevokeSchema) {}
const ReconsentSchema = z.object({ noticeVersion: z.string().min(1), accepted: z.literal(true) });
class ReconsentDto extends createZodDto(ReconsentSchema) {}
/** FR-236: a provider's or the platform's revocation always says why. */
const RevokeAsSchema = z.object({ actor: z.enum(['provider', 'platform']), reason: z.string().trim().min(3).max(200) });
class RevokeAsDto extends createZodDto(RevokeAsSchema) {}
const uuid = new ParseUUIDPipe({ version: '4' });
const LinkSchema = z.object({ accountId: z.string().uuid() });
class LinkDto extends createZodDto(LinkSchema) {}
const DecideSchema = z.object({ linkId: z.string().uuid(), providerFactId: z.string().uuid(), decision: z.enum(CONFLICT_DECISIONS), note: z.string().trim().max(500).nullable().default(null) });
class DecideDto extends createZodDto(DecideSchema) {}
/** A provider's own account reference, as it arrived. */
const ref = (value: string) => {
  if (!/^[A-Za-z0-9._:@-]{1,128}$/.test(value)) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad account reference.');
  return value;
};

/** E22: GET /v1/connections/providers — what can be connected at all. */
@Controller('connections')
export class ProvidersController {
  constructor(private readonly connections: ConnectionsService) {}

  @Get('providers')
  providers(): { providers: readonly ProviderInfo[] } {
    return { providers: this.connections.available() };
  }
}

/** E22 / US-104: a space's connections, and the consent that makes one. */
@Controller('spaces/:spaceId/connections')
export class ConnectionsController {
  constructor(private readonly connections: ConnectionsService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('spaceId', new ParseUUIDPipe({ version: '4' })) spaceId: string): Promise<{ connections: ConnectionView[] }> {
    return { connections: await this.connections.list(auth.user.id, spaceId) };
  }

  /** FR-229: the consent screen, for exactly this request. */
  @Get('notice')
  async notice(@CurrentSession() auth: ActiveSession, @Param('spaceId', new ParseUUIDPipe({ version: '4' })) spaceId: string, @Query() query: NoticeQueryDto): Promise<{ notice: ConsentNotice }> {
    return { notice: await this.connections.notice(auth.user.id, spaceId, query) };
  }

  /** US-105 / FR-231: one action ends it — the grant is deleted in this request. */
  @Post(':connectionId/revoke')
  @HttpCode(HttpStatus.OK)
  async revoke(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('connectionId', uuid) connectionId: string, @Body() body: RevokeDto): Promise<{ connection: ConnectionView }> {
    return { connection: await this.connections.revoke(auth.user.id, spaceId, connectionId, body.reason) };
  }

  /** AC-22.2: the changed notice, to read before agreeing again. */
  @Get(':connectionId/notice')
  async reconsentNotice(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('connectionId', uuid) connectionId: string): Promise<{ notice: ConsentNotice }> {
    return { notice: await this.connections.reconsentNotice(auth.user.id, spaceId, connectionId) };
  }

  @Post(':connectionId/reconsent')
  @HttpCode(HttpStatus.OK)
  async reconsent(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('connectionId', uuid) connectionId: string, @Body() body: ReconsentDto): Promise<{ connection: ConnectionView }> {
    return { connection: await this.connections.reconsent(auth.user.id, spaceId, connectionId, body.noticeVersion) };
  }

  @Post()
  async connect(@CurrentSession() auth: ActiveSession, @Param('spaceId', new ParseUUIDPipe({ version: '4' })) spaceId: string, @Body() body: ConnectDto): Promise<{ connection: ConnectionView }> {
    return { connection: await this.connections.connect(auth.user.id, spaceId, body) };
  }
}

/** E23 / US-107: what providers say this space's accounts hold — each figure with its age and label. */
@Controller('spaces/:spaceId/provider-balances')
export class ProviderBalancesController {
  constructor(private readonly connections: ConnectionsService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string): Promise<{ balances: ProviderBalance[] }> {
    return { balances: await this.connections.balances(auth.user.id, spaceId) };
  }
}

/** E23 / US-108: provenance — what providers sent, linked to the books, and where the two disagree. */
@Controller('spaces/:spaceId')
export class ProvenanceController {
  constructor(private readonly provenance: ProvenanceService) {}

  /** FR-243, AC-23.4: each transaction once, its repeats named beside it. */
  @Get('provider-transactions')
  async transactions(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string): Promise<{ transactions: ProviderTransaction[] }> {
    return { transactions: await this.provenance.transactions(auth.user.id, spaceId) };
  }

  /** FR-241: "this bank account is my account X". */
  @Put('connections/:connectionId/links/:accountRef')
  @HttpCode(HttpStatus.NO_CONTENT)
  async link(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('connectionId', uuid) connectionId: string, @Param('accountRef') accountRef: string, @Body() body: LinkDto): Promise<void> {
    await this.provenance.link(auth.user.id, spaceId, connectionId, ref(accountRef), body.accountId);
  }

  @Delete('connections/:connectionId/links/:accountRef')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unlink(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('connectionId', uuid) connectionId: string, @Param('accountRef') accountRef: string): Promise<void> {
    await this.provenance.unlink(auth.user.id, spaceId, connectionId, ref(accountRef));
  }

  /** FR-242, AC-23.2: both figures, their sources, labels and effects. */
  @Get('figure-conflicts')
  async comparisons(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string): Promise<{ comparisons: Comparison[] }> {
    return { comparisons: await this.provenance.comparisons(auth.user.id, spaceId) };
  }

  @Post('figure-conflicts')
  @HttpCode(HttpStatus.OK)
  async decide(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Body() body: DecideDto): Promise<{ comparison: Comparison }> {
    return { comparison: await this.provenance.decide(auth.user.id, spaceId, body) };
  }
}

/** Routes the daily cron, a provider's notice, or an operator calls — never the browser. */
@Controller('internal/connections')
export class InternalConnectionsController {
  constructor(
    private readonly connections: ConnectionsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** The daily read of every live connection (US-105). */
  @Public()
  @Post('sync')
  @HttpCode(HttpStatus.OK)
  async sync(@Headers('x-internal-token') token: string | undefined): Promise<{ read: number; facts: number; refused: number }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return this.connections.sync();
  }

  /** FR-236: ended by the provider, or by the platform on a security ground. */
  @Public()
  @Post(':connectionId/revoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revoke(@Headers('x-internal-token') token: string | undefined, @Param('connectionId', uuid) connectionId: string, @Body() body: RevokeAsDto): Promise<void> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    await this.connections.revokeAs(body.actor, connectionId, body.reason);
  }
}
