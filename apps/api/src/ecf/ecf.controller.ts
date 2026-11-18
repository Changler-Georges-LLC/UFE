import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { Requires } from '../commercial/requires';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { EcfDocumentView, EcfService, IssuableSale } from './ecf.service';

const IssueSchema = z.object({ saleId: z.uuid() });
class IssueDto extends createZodDto(IssueSchema) {}
const Id = new ParseUUIDPipe({ version: '4' });

/** E19: electronic invoices, issued from sales through the partner's adapter. */
@Requires('business')
@Controller('spaces/:id/ecf-documents')
export class EcfController {
  constructor(private readonly ecf: EcfService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string): Promise<{ documents: EcfDocumentView[]; issuable: IssuableSale[]; simulated: boolean }> {
    return this.ecf.list(auth.user.id, spaceId);
  }

  @Post()
  async issue(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Headers('idempotency-key') key: string | undefined, @Body() body: IssueDto): Promise<{ document: EcfDocumentView }> {
    return { document: await this.ecf.issue(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** US-094: one document — its state, every move, and what the partner said. */
  @Get(':documentId')
  async get(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('documentId', Id) documentId: string): Promise<{ document: EcfDocumentView }> {
    return { document: await this.ecf.get(auth.user.id, spaceId, documentId) };
  }

  /** US-094: ask the partner about a submission still waiting for its answer. */
  @Post(':documentId/status')
  @HttpCode(HttpStatus.OK)
  async check(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('documentId', Id) documentId: string): Promise<{ document: EcfDocumentView; answer: string }> {
    return this.ecf.check(auth.user, spaceId, documentId);
  }
}
