import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession, Public } from '../auth/session.guard';
import { assertInternalToken } from '../common/internal-token';
import { ENV, Env } from '../config/env';
import type { ActiveSession } from '../auth/session.service';
import { Requires } from '../commercial/requires';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { EcfDocumentView, EcfList, EcfService } from './ecf.service';

const IssueSchema = z.object({ saleId: z.uuid() });
class IssueDto extends createZodDto(IssueSchema) {}
const CorrectSchema = z.object({ encf: z.string().trim().min(1).max(20), reason: z.string().trim().min(1).max(300) });
class CorrectDto extends createZodDto(CorrectSchema) {}
const Id = new ParseUUIDPipe({ version: '4' });

/** E19: electronic invoices, issued from sales through the partner's adapter. */
@Requires('business')
@Controller('spaces/:id/ecf-documents')
export class EcfController {
  constructor(private readonly ecf: EcfService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string): Promise<EcfList> {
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

  /** US-096 / FR-207: a credit note correcting an accepted document; the original is never changed. */
  @Post(':documentId/corrections')
  async correct(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Id) spaceId: string,
    @Param('documentId', Id) documentId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CorrectDto,
  ): Promise<{ document: EcfDocumentView }> {
    return { document: await this.ecf.correct(auth.user, spaceId, documentId, requireIdempotencyKey(key), body) };
  }

  /** US-095: carry on a draft stopped by an expired certificate or an unreachable authority. */
  @Post(':documentId/continue')
  @HttpCode(HttpStatus.OK)
  async continue(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('documentId', Id) documentId: string): Promise<{ document: EcfDocumentView }> {
    return { document: await this.ecf.continue(auth.user, spaceId, documentId) };
  }

  /** US-094: ask the partner about a submission still waiting for its answer. */
  @Post(':documentId/status')
  @HttpCode(HttpStatus.OK)
  async check(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('documentId', Id) documentId: string): Promise<{ document: EcfDocumentView; answer: string }> {
    return this.ecf.check(auth.user, spaceId, documentId);
  }
}

/** Contingent documents sent again (AC-19.4: queued); the daily cron runs the same. Never the browser. */
@Controller('internal/ecf')
export class InternalEcfController {
  constructor(
    private readonly ecf: EcfService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Post('resend')
  @HttpCode(HttpStatus.OK)
  async resend(@Headers('x-internal-token') token: string | undefined): Promise<{ resent: number; answered: number; waiting: number }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return this.ecf.resendContingent();
  }
}
