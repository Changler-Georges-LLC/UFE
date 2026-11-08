import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AppError } from '../common/errors';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { ATTACHMENT_TARGETS } from '../db/schema';
import { AttachmentsService, AttachmentView } from './attachments.service';
import { EvidenceService, EvidenceSummary } from './evidence.service';
import { Requires } from '../commercial/requires';

const Words = z.record(z.string().max(60), z.string().max(400));
export const EvidenceSchema = z.object({ from: z.iso.date(), to: z.iso.date(), names: Words.optional(), labels: Words.optional() });
class EvidenceDto extends createZodDto(EvidenceSchema) {}

const SearchQuery = z.object({ kind: z.enum(ATTACHMENT_TARGETS).optional(), q: z.string().trim().max(100).optional() });
class SearchDto extends createZodDto(SearchQuery) {}
const EditSchema = z
  .object({ label: z.string().trim().max(80).nullable().optional(), expiresOn: z.iso.date().nullable().optional() })
  .refine((v) => v.label !== undefined || v.expiresOn !== undefined, { message: 'Change something.' });
class EditDto extends createZodDto(EditSchema) {}

/** FR-126: an expiry date sent with an upload, in a header beside the file. */
function expiry(header: string | undefined): string | undefined {
  if (!header) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(header) || Number.isNaN(Date.parse(header))) throw new AppError(HttpStatus.BAD_REQUEST, 'expires_on_invalid', 'An expiry date is written YYYY-MM-DD.');
  return header;
}
const labelOf = (header: string | undefined) => (header ? decodeURIComponent(header).slice(0, 80) : undefined);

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
  @Requires('documents')
  @Post('entries/:entryId/attachments')
  @HttpCode(HttpStatus.CREATED)
  async attach(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('entryId', Uuid) entryId: string,
    @Headers('content-type') contentType: string | undefined,
    @Headers('x-filename') filename: string | undefined,
    @Headers('x-label') label: string | undefined,
    @Headers('x-expires-on') expiresOn: string | undefined,
    @Body() body: unknown,
  ): Promise<{ attachment: AttachmentView }> {
    return { attachment: await this.attachments.attach(auth.user, spaceId, entryId, { body, contentType, filename }, labelOf(label), expiry(expiresOn)) };
  }

  /** US-064 / FR-125: the documents of an obligation (a contract) or an asset (a title, a warranty). */
  @Get('obligations/:targetId/attachments')
  async forObligation(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('targetId', Uuid) targetId: string): Promise<{ attachments: AttachmentView[] }> {
    return { attachments: await this.attachments.forTarget(auth.user.id, spaceId, { kind: 'obligation', id: targetId }) };
  }

  @Get('assets/:targetId/attachments')
  async forAsset(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('targetId', Uuid) targetId: string): Promise<{ attachments: AttachmentView[] }> {
    return { attachments: await this.attachments.forTarget(auth.user.id, spaceId, { kind: 'asset', id: targetId }) };
  }

  @Requires('documents')
  @Post('obligations/:targetId/attachments')
  @HttpCode(HttpStatus.CREATED)
  async attachToObligation(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('targetId', Uuid) targetId: string,
    @Headers('content-type') contentType: string | undefined,
    @Headers('x-filename') filename: string | undefined,
    @Headers('x-label') label: string | undefined,
    @Headers('x-expires-on') expiresOn: string | undefined,
    @Body() body: unknown,
  ): Promise<{ attachment: AttachmentView }> {
    return { attachment: await this.attachments.attachTo(auth.user, spaceId, { kind: 'obligation', id: targetId }, { body, contentType, filename }, labelOf(label), expiry(expiresOn)) };
  }

  @Requires('documents')
  @Post('assets/:targetId/attachments')
  @HttpCode(HttpStatus.CREATED)
  async attachToAsset(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('targetId', Uuid) targetId: string,
    @Headers('content-type') contentType: string | undefined,
    @Headers('x-filename') filename: string | undefined,
    @Headers('x-label') label: string | undefined,
    @Headers('x-expires-on') expiresOn: string | undefined,
    @Body() body: unknown,
  ): Promise<{ attachment: AttachmentView }> {
    return { attachment: await this.attachments.attachTo(auth.user, spaceId, { kind: 'asset', id: targetId }, { body, contentType, filename }, labelOf(label), expiry(expiresOn)) };
  }

  /** US-064: every document of the space, found by what it proves. */
  @Get('documents')
  async search(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() q: SearchDto): Promise<{ documents: AttachmentView[] }> {
    return { documents: await this.attachments.search(auth.user.id, spaceId, q) };
  }

  /** FR-126: what expires soon, or just did. */
  @Get('documents/expiring')
  async expiring(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ documents: AttachmentView[] }> {
    return { documents: await this.attachments.expiring(auth.user.id, spaceId) };
  }

  @Requires('documents')
  @Patch('attachments/:attachmentId')
  async edit(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('attachmentId', Uuid) attachmentId: string,
    @Body() body: EditDto,
  ): Promise<{ attachment: AttachmentView }> {
    return { attachment: await this.attachments.edit(auth.user, spaceId, attachmentId, body) };
  }

  /** AC-11.4: a new version, marked current; the replaced one stays retrievable. */
  @Requires('documents')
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
