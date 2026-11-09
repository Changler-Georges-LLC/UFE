import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CONNECTION_MONTHS, CONNECTION_SCOPES, DEFAULT_CONNECTION_MONTHS } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import type { ProviderInfo } from './connection-provider';
import { ConnectionsService, ConnectionView, ConsentNotice } from './connections.service';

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

  @Post()
  async connect(@CurrentSession() auth: ActiveSession, @Param('spaceId', new ParseUUIDPipe({ version: '4' })) spaceId: string, @Body() body: ConnectDto): Promise<{ connection: ConnectionView }> {
    return { connection: await this.connections.connect(auth.user.id, spaceId, body) };
  }
}
