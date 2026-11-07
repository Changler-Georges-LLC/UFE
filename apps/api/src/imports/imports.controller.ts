import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { BatchView, NotebookPreview, NotebookService } from './notebook.service';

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

const SpaceId = new ParseUUIDPipe({ version: '4' });

/** E11: bringing records in. US-060 — a notebook page, typed in, previewed, then written. */
@Controller('spaces/:id/imports')
export class ImportsController {
  constructor(private readonly notebook: NotebookService) {}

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
}
