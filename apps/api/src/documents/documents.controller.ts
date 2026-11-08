import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseIntPipe, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AttachmentsService, AttachmentView } from './attachments.service';
import { EvidenceService, EvidenceSummary } from './evidence.service';

const Words = z.record(z.string().max(60), z.string().max(400));
export const EvidenceSchema = z.object({ from: z.iso.date(), to: z.iso.date(), names: Words.optional(), labels: Words.optional() });
class EvidenceDto extends createZodDto(EvidenceSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const Uuid = new ParseUUIDPipe({ version: '4' });

/** US-062: documents attached to the entries they prove, with their versions and the space's storage. */
@Controller('spaces/:id')
export class DocumentsController {
  constructor(
    private readonly attachments: AttachmentsService,
    private readonly evidence: EvidenceService,
  ) {}

  /** US-063: what a package for the period would hold, before it is made. */
  @Post('evidence/summary')
  @HttpCode(HttpStatus.OK)
  async evidenceSummary(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: EvidenceDto): Promise<{ summary: EvidenceSummary }> {
    return { summary: await this.evidence.summary(auth.user.id, spaceId, body.from, body.to) };
  }

  /** US-063 / FR-127: the package itself — a ZIP of the entries, their documents and a manifest. */
  @Post('evidence')
  @HttpCode(HttpStatus.OK)
  async evidencePackage(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Body() body: EvidenceDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Buffer> {
    const archive = await this.evidence.build(auth.user.id, spaceId, body);
    void reply
      .header('content-type', 'application/zip')
      .header('content-disposition', `attachment; filename="evidencia-${body.from}-${body.to}.zip"`)
      .header('cache-control', 'no-store');
    return archive;
  }

  /** FR-130: how much room there is, stated before any upload. */
  @Get('documents/usage')
  async usage(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string) {
    return { usage: await this.attachments.usage(auth.user.id, spaceId) };
  }

  /** AC-11.5: an entry's documents, current versions first-hand. */
  @Get('entries/:entryId/attachments')
  async forEntry(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('entryId', Uuid) entryId: string): Promise<{ attachments: AttachmentView[] }> {
    return { attachments: await this.attachments.forEntry(auth.user.id, spaceId, entryId) };
  }

  /** The file is the body, its type in Content-Type, its name (URI-encoded) in X-Filename, a label in X-Label. */
  @Post('entries/:entryId/attachments')
  @HttpCode(HttpStatus.CREATED)
  async attach(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('entryId', Uuid) entryId: string,
    @Headers('content-type') contentType: string | undefined,
    @Headers('x-filename') filename: string | undefined,
    @Headers('x-label') label: string | undefined,
    @Body() body: unknown,
  ): Promise<{ attachment: AttachmentView }> {
    const decoded = label ? decodeURIComponent(label).slice(0, 80) : undefined;
    return { attachment: await this.attachments.attach(auth.user, spaceId, entryId, { body, contentType, filename }, decoded) };
  }

  /** AC-11.4: a new version, marked current; the replaced one stays retrievable. */
  @Post('attachments/:attachmentId/versions')
  @HttpCode(HttpStatus.CREATED)
  async replace(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('attachmentId', Uuid) attachmentId: string,
    @Headers('content-type') contentType: string | undefined,
    @Headers('x-filename') filename: string | undefined,
    @Body() body: unknown,
  ): Promise<{ attachment: AttachmentView }> {
    return { attachment: await this.attachments.replace(auth.user, spaceId, attachmentId, { body, contentType, filename }) };
  }

  @Get('attachments/:attachmentId/versions/:version/file')
  async file(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('attachmentId', Uuid) attachmentId: string,
    @Param('version', ParseIntPipe) version: number,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Buffer> {
    const doc = await this.attachments.file(auth.user.id, spaceId, attachmentId, version);
    void reply
      .header('content-type', doc.contentType)
      .header('content-length', String(doc.sizeBytes))
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(doc.filename)}`)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=31536000, immutable')
      .header('etag', `"${doc.sha256}"`);
    return doc.content;
  }
}
