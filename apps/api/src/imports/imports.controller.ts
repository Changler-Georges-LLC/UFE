import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { FileImportService, FilePreview } from './file-import.service';
import { BatchView, NotebookPreview, NotebookService } from './notebook.service';
import { INSTITUTIONS, TEMPLATES, templateVersion } from './templates';
import { SpacesService } from '../spaces/spaces.service';
import { Requires } from '../commercial/requires';

export const NotebookSchema = z.object({
  moneyAccountId: z.uuid(),
  rows: z
    .array(
      z.object({
        date: z.iso.date(),
        description: z.string().trim().min(1).max(120),
        amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/),
        direction: z.enum(['in', 'out']),
        categoryAccountId: z.uuid().optional(),
      }),
    )
    .min(1)
    .max(200),
});
export class NotebookDto extends createZodDto(NotebookSchema) {}

const Column = z.number().int().min(0).max(200);
export const FileSchema = z.object({
  moneyAccountId: z.uuid(),
  csv: z.string().min(1).max(900_000),
  fileName: z.string().trim().min(1).max(200).optional(),
  mapping: z
    .object({ date: Column, description: Column, amount: Column, out: Column, in: Column, reference: Column, balance: Column })
    .partial()
    .optional(),
  /** US-117: a registered institution's id, or `other`; any id the registry does not know takes the fallback. */
  institution: z
    .string()
    .regex(/^[a-z_]{1,40}$/)
    .optional(),
});
export class FileDto extends createZodDto(FileSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });

/** E11: bringing records in. US-060 — a notebook page, typed in, previewed, then written. */
@Requires('imports')
@Controller('spaces/:id/imports')
export class ImportsController {
  constructor(
    private readonly notebook: NotebookService,
    private readonly files: FileImportService,
    private readonly spaces: SpacesService,
  ) {}

  /**
   * US-117 / FR-265: the template registry — each institution UFE reads, and every version of its file it
   * reads, old ones included. An institution not listed imports through the fallback (FR-266).
   */
  @Get('templates')
  async templates(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string) {
    await this.spaces.requirePermission(auth.user.id, spaceId, 'ledger.read');
    return {
      institutions: INSTITUTIONS.map((i) => ({
        ...i,
        versions: TEMPLATES.filter((t) => t.institution === i.id)
          .sort((a, b) => b.version - a.version)
          .map((t) => ({ version: t.version, status: t.status, templateVersion: templateVersion(t), headers: Object.values(t.columns) })),
      })),
    };
  }

  @Get()
  async batches(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ batches: BatchView[] }> {
    return { batches: await this.notebook.batches(auth.user.id, spaceId) };
  }

  /** FR-122: nothing is written; each row is reported new, already recorded, refused or a possible duplicate. */
  @Post('notebook/preview')
  @HttpCode(HttpStatus.OK)
  async preview(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: NotebookDto): Promise<{ preview: NotebookPreview }> {
    return { preview: await this.notebook.preview(auth.user.id, spaceId, body) };
  }

  /** All the new rows, or none of them. */
  @Post('notebook')
  @HttpCode(HttpStatus.CREATED)
  async commit(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: NotebookDto,
  ): Promise<{ batch: BatchView; preview: NotebookPreview }> {
    return this.notebook.commit(auth.user, spaceId, requireIdempotencyKey(key), body);
  }

  /** US-061 / FR-122, FR-129: the file read with its mapping — sample, counts, unreadable lines named — and nothing written. */
  @Post('file/preview')
  @HttpCode(HttpStatus.OK)
  async filePreview(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: FileDto): Promise<{ preview: FilePreview }> {
    return { preview: await this.files.preview(auth.user.id, spaceId, body) };
  }

  /** FR-128: stages the confirmed rows and writes the first chunk. */
  @Post('file')
  @HttpCode(HttpStatus.CREATED)
  async fileStart(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: FileDto,
  ): Promise<{ batch: BatchView }> {
    return { batch: await this.files.start(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** The next chunk — call until the batch is completed; safe to repeat after an interruption. */
  @Post(':batchId/continue')
  @HttpCode(HttpStatus.OK)
  async fileContinue(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('batchId', SpaceId) batchId: string,
  ): Promise<{ batch: BatchView }> {
    return { batch: await this.files.step(auth.user, spaceId, batchId) };
  }

  @Get(':batchId')
  async batch(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('batchId', SpaceId) batchId: string): Promise<{ batch: BatchView }> {
    return { batch: await this.files.batch(auth.user.id, spaceId, batchId) };
  }
}
