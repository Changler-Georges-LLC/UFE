import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post } from '@nestjs/common';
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
}
