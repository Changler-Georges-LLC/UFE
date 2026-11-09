import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { CREDIT_BUREAUS, DISPUTE_ADDABLE_KINDS, DISPUTE_CLAIMS, DISPUTE_OUTCOMES, DISPUTE_PARTIES } from '@ufe/shared';
import type { FastifyReply } from 'fastify';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { DisputesService, DisputeView } from './disputes.service';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const OpenSchema = z
  .object({
    recordId: z.string().uuid().nullable().default(null),
    lender: z.string().trim().min(1).max(120),
    bureau: z.enum(CREDIT_BUREAUS).nullable().default(null),
    bureauName: z.string().trim().max(80).nullable().default(null),
    claimKind: z.enum(DISPUTE_CLAIMS),
    claim: z.string().trim().min(3).max(1000),
    openedOn: day,
  })
  .strict();
class OpenDto extends createZodDto(OpenSchema) {}
const EventSchema = z
  .object({ kind: z.enum(DISPUTE_ADDABLE_KINDS), occurredOn: day, party: z.enum(DISPUTE_PARTIES).nullable().default(null), summary: z.string().trim().min(1).max(1000), expectedBy: day.nullable().default(null) })
  .strict();
class EventDto extends createZodDto(EventSchema) {}
const CloseSchema = z.object({ outcome: z.enum(DISPUTE_OUTCOMES), occurredOn: day, summary: z.string().trim().min(1).max(1000) }).strict();
class CloseDto extends createZodDto(CloseSchema) {}
const uuid = new ParseUUIDPipe({ version: '4' });

/** A header carries the evidence's date and description beside its bytes; both checked here. */
const headerDay = (v: string | undefined) => {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'x-occurred-on must be a date.');
  return v;
};
const headerText = (v: string | undefined) => {
  try {
    return decodeURIComponent(v ?? '').slice(0, 1000);
  } catch {
    throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'x-summary must be URI-encoded.');
  }
};

/** E25 / US-113: credit disputes, as timelines, in the personal space. */
@Controller('spaces/:spaceId/credit/disputes')
export class DisputesController {
  constructor(private readonly disputes: DisputesService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string): Promise<{ disputes: DisputeView[] }> {
    return { disputes: await this.disputes.list(auth.user.id, spaceId) };
  }

  @Post()
  async open(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Body() body: OpenDto): Promise<{ dispute: DisputeView }> {
    return { dispute: await this.disputes.open(auth.user.id, spaceId, body) };
  }

  @Post(':disputeId/events')
  async add(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('disputeId', uuid) id: string, @Body() body: EventDto): Promise<{ dispute: DisputeView }> {
    return { dispute: await this.disputes.add(auth.user.id, spaceId, id, body) };
  }

  /** The file itself is the body; its date and description come in headers. */
  @Post(':disputeId/evidence')
  async evidence(
    @CurrentSession() auth: ActiveSession,
    @Param('spaceId', uuid) spaceId: string,
    @Param('disputeId', uuid) id: string,
    @Headers('content-type') contentType: string | undefined,
    @Headers('x-filename') filename: string | undefined,
    @Headers('x-occurred-on') occurredOn: string | undefined,
    @Headers('x-summary') summary: string | undefined,
    @Body() body: unknown,
  ): Promise<{ dispute: DisputeView }> {
    return { dispute: await this.disputes.evidence(auth.user.id, spaceId, id, { body, contentType, filename: filename ? headerText(filename) : undefined }, { occurredOn: headerDay(occurredOn), summary: headerText(summary) }) };
  }

  @Get(':disputeId/events/:eventId/file')
  async file(
    @CurrentSession() auth: ActiveSession,
    @Param('spaceId', uuid) spaceId: string,
    @Param('disputeId', uuid) id: string,
    @Param('eventId', uuid) eventId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Buffer> {
    const doc = await this.disputes.file(auth.user.id, spaceId, id, eventId);
    void reply
      .header('content-type', doc.contentType)
      .header('content-length', String(doc.sizeBytes))
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(doc.filename)}`)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=31536000, immutable');
    return doc.content;
  }

  @Post(':disputeId/outcome')
  @HttpCode(HttpStatus.OK)
  async close(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('disputeId', uuid) id: string, @Body() body: CloseDto): Promise<{ dispute: DisputeView }> {
    return { dispute: await this.disputes.close(auth.user.id, spaceId, id, body) };
  }
}
