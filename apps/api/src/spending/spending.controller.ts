import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { RefundsService, RefundView } from './refunds.service';
import { CategoryMonth, SpendingService, SpendView } from './spending.service';
import { Requires } from '../commercial/requires';

export const SpendSchema = z.object({
  payee: z.string().trim().min(1).max(120).optional(),
  spentOn: z.iso.date(),
  paymentAccountId: z.uuid(),
  totalMinor: AmountMinor,
  lines: z
    .array(
      z.object({
        categoryAccountId: z.uuid(),
        amountMinor: AmountMinor.optional(),
        weight: z.number().int().min(1).max(1_000_000).optional(),
      }),
    )
    .min(1)
    .max(20),
  note: z.string().trim().min(1).max(200).optional(),
});
export class SpendDto extends createZodDto(SpendSchema) {}

export const RefundSchema = z.object({
  spendId: z.uuid().optional(),
  refundedOn: z.iso.date(),
  depositAccountId: z.uuid().optional(),
  totalMinor: AmountMinor,
  lines: z
    .array(z.object({ categoryAccountId: z.uuid(), amountMinor: AmountMinor }))
    .min(1)
    .max(20)
    .optional(),
  payee: z.string().trim().min(1).max(120).optional(),
  note: z.string().trim().min(1).max(200).optional(),
});
export class RefundDto extends createZodDto(RefundSchema) {}

const ListQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(30) });
const MonthQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() });
const SpaceId = new ParseUUIDPipe({ version: '4' });
const Uuid = new ParseUUIDPipe({ version: '4' });

@Controller('spaces/:id')
export class SpendingController {
  constructor(
    private readonly spending: SpendingService,
    private readonly refunds: RefundsService,
  ) {}

  /** POST /v1/spaces/:id/refunds — US-021: money back, as a contra to the categories it was spent on. */
  @Post('refunds')
  @HttpCode(HttpStatus.CREATED)
  async refund(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: RefundDto,
  ): Promise<{ refund: RefundView }> {
    return { refund: await this.refunds.record(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get('refunds')
  async listRefunds(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<{ refunds: RefundView[] }> {
    const parsed = ListQuery.safeParse(query);
    if (!parsed.success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad limit.', parsed.error.issues);
    return { refunds: await this.refunds.list(auth.user.id, spaceId, parsed.data.limit) };
  }

  /** POST /v1/spaces/:id/spending — US-020: a purchase, with what it was for (one category or a split). */
  @Post('spending')
  @HttpCode(HttpStatus.CREATED)
  async record(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: SpendDto,
  ): Promise<{ spend: SpendView }> {
    return { spend: await this.spending.record(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get('spending')
  async list(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<{ spending: SpendView[] }> {
    const parsed = ListQuery.safeParse(query);
    if (!parsed.success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad limit.', parsed.error.issues);
    return { spending: await this.spending.list(auth.user.id, spaceId, parsed.data.limit) };
  }

  /** GET /v1/spaces/:id/spending/by-category?month=YYYY-MM — what the month's purchases were for. */
  @Get('spending/by-category')
  async byCategory(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<CategoryMonth> {
    const parsed = MonthQuery.safeParse(query);
    if (!parsed.success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad month.', parsed.error.issues);
    return this.spending.month(auth.user.id, spaceId, parsed.data.month);
  }

  @Get('spending/:spendId')
  async get(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('spendId', Uuid) spendId: string,
  ): Promise<{ spend: SpendView }> {
    return { spend: await this.spending.get(auth.user.id, spaceId, spendId) };
  }

  /**
   * POST /v1/spaces/:id/spending/:spendId/receipts — the file itself is the body, its type in
   * Content-Type and its name (URI-encoded) in X-Filename.
   */
  @Requires('documents')
  @Post('spending/:spendId/receipts')
  @HttpCode(HttpStatus.CREATED)
  async attach(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('spendId', Uuid) spendId: string,
    @Headers('content-type') contentType: string | undefined,
    @Headers('x-filename') filename: string | undefined,
    @Body() body: unknown,
  ): Promise<{ spend: SpendView }> {
    return { spend: await this.spending.attachReceipt(auth.user, spaceId, spendId, { body, contentType, filename }) };
  }

  /** GET /v1/spaces/:id/documents/:documentId — the stored file, shown inline, never sniffed by the browser. */
  @Get('documents/:documentId')
  async document(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('documentId', Uuid) documentId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Buffer> {
    const doc = await this.spending.document(auth.user.id, spaceId, documentId);
    void reply
      .header('content-type', doc.contentType)
      .header('content-length', String(doc.sizeBytes))
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(doc.filename)}`)
      .header('x-content-type-options', 'nosniff')
      // Content-addressed: these bytes never change, but they are private to the space.
      .header('cache-control', 'private, max-age=31536000, immutable')
      .header('etag', `"${doc.sha256}"`);
    return doc.content;
  }
}
