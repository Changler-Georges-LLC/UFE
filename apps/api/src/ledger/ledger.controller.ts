import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { REVERSAL_REASONS } from '../db/schema';
import { AccountView, EntryView, LedgerService } from './ledger.service';

/** INV-13: amounts are integer minor units sent as strings, so no client ever rounds a float. */
const AmountMinor = z.string().regex(/^[1-9][0-9]{0,15}$/, 'A positive whole number of minor units, as a string');

export const PostEntrySchema = z.object({
  date: z.iso.date(),
  description: z.string().trim().min(1).max(200),
  lines: z
    .array(
      z.object({
        accountId: z.uuid(),
        direction: z.enum(['debit', 'credit']),
        amountMinor: AmountMinor,
      }),
    )
    .min(2)
    .max(50),
});
export class PostEntryDto extends createZodDto(PostEntrySchema) {}

export const ReverseEntrySchema = z.object({
  reason: z.enum(REVERSAL_REASONS),
  note: z.string().trim().min(1).max(300).optional(),
  date: z.iso.date().optional(),
});
export class ReverseEntryDto extends createZodDto(ReverseEntrySchema) {}

function requireIdempotencyKey(key: string | undefined): string {
  if (!key || key.length < 8 || key.length > 100 || !/^[\w.:-]+$/.test(key)) {
    throw new AppError(
      HttpStatus.BAD_REQUEST,
      'idempotency_key_required',
      'Send an Idempotency-Key header of 8 to 100 letters, digits, ".", ":", "_" or "-".',
    );
  }
  return key;
}

const ListQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
const SpaceId = new ParseUUIDPipe({ version: '4' });

@Controller('spaces/:id')
export class LedgerController {
  constructor(private readonly ledger: LedgerService) {}

  /** GET /v1/spaces/:id/accounts — accounts with balances derived from lines (FR-019). */
  @Get('accounts')
  async accounts(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
  ): Promise<{ accounts: AccountView[] }> {
    return { accounts: await this.ledger.listAccounts(auth.user.id, spaceId) };
  }

  /** POST /v1/spaces/:id/entries — post a journal entry; requires an idempotency key; refuses unbalanced. */
  @Post('entries')
  @HttpCode(HttpStatus.CREATED)
  async post(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: PostEntryDto,
  ): Promise<{ entry: EntryView }> {
    return { entry: await this.ledger.post(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** POST /v1/spaces/:id/entries/:entryId/reversal — reverse with a reason code; links to the original. */
  @Post('entries/:entryId/reversal')
  @HttpCode(HttpStatus.CREATED)
  async reverse(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('entryId', new ParseUUIDPipe({ version: '4' })) entryId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ReverseEntryDto,
  ): Promise<{ entry: EntryView }> {
    return { entry: await this.ledger.reverse(auth.user, spaceId, entryId, requireIdempotencyKey(key), body) };
  }

  @Get('entries/:entryId')
  async entry(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('entryId', new ParseUUIDPipe({ version: '4' })) entryId: string,
  ): Promise<{ entry: EntryView }> {
    return { entry: await this.ledger.getEntry(auth.user.id, spaceId, entryId) };
  }

  @Get('entries')
  async entries(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<{ entries: EntryView[] }> {
    const { limit } = ListQuery.parse(query);
    return { entries: await this.ledger.listEntries(auth.user.id, spaceId, limit) };
  }
}
