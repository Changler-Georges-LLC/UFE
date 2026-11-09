import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { RATE_PATTERN, SUPPORTED_CURRENCIES } from '@ufe/shared';
import { REVERSAL_REASONS } from '../db/schema';
import { CASH_COUNT_REASONS, MONEY_KINDS } from '../db/schema';
import { AccountsService } from './accounts.service';
import { AvailableMoney, AvailableMoneyService, HoldView } from './available-money.service';
import { CashCountService, CashCountView } from './cash-count.service';
import { CategoriesService } from './categories.service';
import { CsvLocale, drillDownCsv } from './csv';
import { DrillDown, DrillDownService } from './drilldown.service';
import { AccountView, EntryView, LedgerService } from './ledger.service';

/** INV-13: amounts are integer minor units sent as strings, so no client ever rounds a float. */
export const AmountMinor = z.string().regex(/^[1-9][0-9]{0,15}$/, 'A positive whole number of minor units, as a string');

export const PostEntrySchema = z.object({
  date: z.iso.date(),
  description: z.string().trim().min(1).max(200),
  lines: z
    .array(
      z.object({
        accountId: z.uuid(),
        direction: z.enum(['debit', 'credit']),
        amountMinor: AmountMinor,
        // FR-024: on a line of an account held in another currency, its amount in that currency.
        foreignAmountMinor: z.string().regex(/^(0|[1-9][0-9]{0,15})$/).optional(),
      }),
    )
    .min(2)
    .max(50),
  /** FR-024: the transaction currency, its rate and the rate's source — needed when a line's account is foreign. */
  fx: z
    .object({ currency: z.enum(SUPPORTED_CURRENCIES), rate: z.string().regex(RATE_PATTERN), rateSource: z.string().trim().min(1).max(160) })
    .strict()
    .optional(),
  /** US-121 / FR-279: the cost centre and project its income and expense lines belong to. */
  dimensions: z.object({ costCentreId: z.uuid().optional(), projectId: z.uuid().optional() }).strict().optional(),
});
export class PostEntryDto extends createZodDto(PostEntrySchema) {}

export const TransferSchema = z
  .object({
    fromAccountId: z.uuid(),
    toAccountId: z.uuid(),
    amountMinor: AmountMinor,
    date: z.iso.date(),
    description: z.string().trim().min(1).max(200).optional(),
  });
export class TransferDto extends createZodDto(TransferSchema) {}

export const ReverseEntrySchema = z.object({
  reason: z.enum(REVERSAL_REASONS),
  note: z.string().trim().min(1).max(300).optional(),
  date: z.iso.date().optional(),
});
export class ReverseEntryDto extends createZodDto(ReverseEntrySchema) {}

export function requireIdempotencyKey(key: string | undefined): string {
  if (!key || key.length < 8 || key.length > 100 || !/^[\w.:-]+$/.test(key)) {
    throw new AppError(
      HttpStatus.BAD_REQUEST,
      'idempotency_key_required',
      'Send an Idempotency-Key header of 8 to 100 letters, digits, ".", ":", "_" or "-".',
    );
  }
  return key;
}

export const CreateAccountSchema = z.object({
  kind: z.enum(MONEY_KINDS),
  name: z.string().trim().min(1).max(80),
  institution: z.string().trim().min(1).max(80).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  openingBalanceMinor: z.string().regex(/^(0|[1-9][0-9]{0,15})$/).optional(),
  openingDate: z.iso.date().optional(),
  /** FR-024: for an account held in another currency, the rate its opening balance was converted at. */
  openingRate: z.string().regex(RATE_PATTERN).optional(),
  openingRateSource: z.string().trim().min(1).max(160).optional(),
});
export class CreateAccountDto extends createZodDto(CreateAccountSchema) {}

export const CreateCategorySchema = z.object({
  type: z.enum(['expense', 'income']),
  name: z.string().trim().min(1).max(80),
});
export class CreateCategoryDto extends createZodDto(CreateCategorySchema) {}

/** US-034: only me, the members named, or the whole household. */
export const SharingSchema = z
  .object({ visibility: z.enum(['private', 'selected', 'space']), memberIds: z.array(z.uuid()).max(50).optional() })
  .refine((v) => v.visibility === 'selected' || v.memberIds === undefined || v.memberIds.length === 0, {
    message: 'Members are named only when sharing with selected members.',
    path: ['memberIds'],
  });
export class SharingDto extends createZodDto(SharingSchema) {}

/** `null` gives a template category back its translated name. */
export const RenameCategorySchema = z.object({ name: z.string().trim().min(1).max(80).nullable() });
export class RenameCategoryDto extends createZodDto(RenameCategorySchema) {}

export const MergeCategorySchema = z.object({ intoId: z.uuid() });
export class MergeCategoryDto extends createZodDto(MergeCategorySchema) {}

export const CashCountSchema = z.object({
  accountId: z.uuid(),
  countedMinor: z.string().regex(/^(0|[1-9][0-9]{0,15})$/),
  reason: z.enum(CASH_COUNT_REASONS).optional(),
  note: z.string().trim().min(1).max(300).optional(),
  date: z.iso.date().optional(),
  /** US-051: how many of each bill and coin, keyed by value in minor units. */
  denominations: z.record(z.string().regex(/^[1-9][0-9]{0,9}$/), z.number().int().min(0).max(100_000)).optional(),
});
export class CashCountDto extends createZodDto(CashCountSchema) {}

export const HoldSchema = z.object({
  name: z.string().trim().min(1).max(80),
  amountMinor: AmountMinor,
  expiresOn: z.iso.date(),
  accountId: z.uuid().optional(),
});
export class HoldDto extends createZodDto(HoldSchema) {}

const HorizonQuery = z.object({ horizon: z.enum(['now', 'month', 'all']).default('month') });

const DrillQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  cursor: z.string().max(500).optional(),
  order: z.enum(['newest', 'oldest']).default('newest'),
});
const CsvQuery = z.object({ lang: z.enum(['es', 'en', 'fr']).default('es') });
const AccountId = new ParseUUIDPipe({ version: '4' });

const ListQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
const SpaceId = new ParseUUIDPipe({ version: '4' });

@Controller('spaces/:id')
export class LedgerController {
  constructor(
    private readonly ledger: LedgerService,
    private readonly drill: DrillDownService,
    private readonly accountsService: AccountsService,
    private readonly cashCounts: CashCountService,
    private readonly available: AvailableMoneyService,
    private readonly categories: CategoriesService,
  ) {}

  /** POST /v1/spaces/:id/categories — DEV-027: a spending or income category of your own. */
  @Post('categories')
  @HttpCode(HttpStatus.CREATED)
  async createCategory(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CreateCategoryDto,
  ): Promise<{ account: AccountView }> {
    const created = await this.categories.create(auth.user, spaceId, requireIdempotencyKey(key), body);
    return { account: await this.accountView(auth.user.id, spaceId, created.id) };
  }

  @Patch('categories/:accountId')
  async renameCategory(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('accountId', AccountId) accountId: string,
    @Body() body: RenameCategoryDto,
  ): Promise<{ account: AccountView }> {
    await this.categories.rename(auth.user, spaceId, accountId, body.name);
    return { account: await this.accountView(auth.user.id, spaceId, accountId) };
  }

  /** FR-045: fold a category into another; its lines stay as posted and now count as the target. */
  @Post('categories/:accountId/merge')
  @HttpCode(HttpStatus.OK)
  async mergeCategory(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('accountId', AccountId) accountId: string,
    @Body() body: MergeCategoryDto,
  ): Promise<{ account: AccountView; into: AccountView }> {
    await this.categories.merge(auth.user, spaceId, accountId, body.intoId);
    return {
      account: await this.accountView(auth.user.id, spaceId, accountId),
      into: await this.accountView(auth.user.id, spaceId, body.intoId),
    };
  }

  /** AC-04.5: refused with archiving offered when the category holds entries. */
  @Delete('categories/:accountId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteCategory(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('accountId', AccountId) accountId: string,
  ): Promise<void> {
    await this.categories.remove(auth.user, spaceId, accountId);
  }

  /** GET /v1/spaces/:id/available-money?horizon= — US-016: five components, each drillable. */
  @Get('available-money')
  async availableMoney(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<AvailableMoney> {
    const parsed = HorizonQuery.safeParse(query);
    if (!parsed.success) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Unknown horizon.', parsed.error.issues);
    }
    return this.available.compute(auth.user.id, spaceId, parsed.data.horizon);
  }

  /** FR-034: a named, dated reduction of available money; never an entry. */
  @Post('holds')
  @HttpCode(HttpStatus.CREATED)
  async createHold(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: HoldDto,
  ): Promise<{ hold: HoldView }> {
    return { hold: await this.available.createHold(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get('holds')
  async listHolds(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
  ): Promise<{ holds: HoldView[] }> {
    return { holds: await this.available.listHolds(auth.user.id, spaceId) };
  }

  @Post('holds/:holdId/release')
  @HttpCode(HttpStatus.OK)
  async releaseHold(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('holdId', new ParseUUIDPipe({ version: '4' })) holdId: string,
  ): Promise<{ hold: HoldView }> {
    return { hold: await this.available.releaseHold(auth.user, spaceId, holdId) };
  }

  /** POST /v1/spaces/:id/cash-counts — US-015: count the cash; a difference posts with its reason. */
  @Post('cash-counts')
  @HttpCode(HttpStatus.CREATED)
  async countCash(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CashCountDto,
  ): Promise<{ count: CashCountView }> {
    return { count: await this.cashCounts.record(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get('accounts/:accountId/cash-counts')
  async cashCountHistory(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('accountId', AccountId) accountId: string,
  ): Promise<{ counts: CashCountView[] }> {
    return { counts: await this.cashCounts.list(auth.user.id, spaceId, accountId) };
  }

  /** POST /v1/spaces/:id/accounts — US-013: a money account with its opening balance entry. */
  @Post('accounts')
  @HttpCode(HttpStatus.CREATED)
  async createAccount(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CreateAccountDto,
  ): Promise<{ account: AccountView }> {
    const created = await this.accountsService.create(auth.user, spaceId, requireIdempotencyKey(key), body);
    return { account: await this.accountView(auth.user.id, spaceId, created.id) };
  }

  /** FR-022: archive instead of delete; the history stays as it was. */
  @Post('accounts/:accountId/archive')
  @HttpCode(HttpStatus.OK)
  async archive(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('accountId', AccountId) accountId: string,
  ): Promise<{ account: AccountView }> {
    await this.accountsService.setArchived(auth.user, spaceId, accountId, true);
    return { account: await this.accountView(auth.user.id, spaceId, accountId) };
  }

  @Post('accounts/:accountId/unarchive')
  @HttpCode(HttpStatus.OK)
  async unarchive(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('accountId', AccountId) accountId: string,
  ): Promise<{ account: AccountView }> {
    await this.accountsService.setArchived(auth.user, spaceId, accountId, false);
    return { account: await this.accountView(auth.user.id, spaceId, accountId) };
  }

  /** US-034: the household's other members, to choose from when sharing an account. */
  @Get('share-with')
  async shareWith(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ members: { userId: string; email: string }[] }> {
    return { members: await this.accountsService.shareCandidates(auth.user.id, spaceId) };
  }

  /** US-034: who sees one of my accounts — only me, named members, or the whole household. */
  @Put('accounts/:accountId/sharing')
  async sharing(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('accountId', AccountId) accountId: string,
    @Body() body: SharingDto,
  ): Promise<{ account: AccountView }> {
    await this.accountsService.setSharing(auth.user, spaceId, accountId, body);
    return { account: await this.accountView(auth.user.id, spaceId, accountId) };
  }

  private async accountView(userId: string, spaceId: string, accountId: string): Promise<AccountView> {
    const all = await this.ledger.listAccounts(userId, spaceId);
    return all.find((a) => a.id === accountId)!;
  }

  /** GET /v1/spaces/:id/accounts — accounts with balances derived from lines (FR-019). */
  @Get('accounts')
  async accounts(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
  ): Promise<{ accounts: AccountView[] }> {
    return { accounts: await this.ledger.listAccounts(auth.user.id, spaceId) };
  }

  /** GET /v1/spaces/:id/accounts/:accountId/lines — US-012: the exact lines behind a balance, paged. */
  @Get('accounts/:accountId/lines')
  async lines(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('accountId', AccountId) accountId: string,
    @Query() query: Record<string, string>,
  ): Promise<DrillDown> {
    const parsed = DrillQuery.safeParse(query);
    if (!parsed.success) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Invalid query.', parsed.error.issues);
    }
    return this.drill.lines(auth.user.id, spaceId, accountId, parsed.data);
  }

  /** The same drill-down as a CSV file, oldest first (FR-023: drill-downs are exportable). */
  @Get('accounts/:accountId/lines.csv')
  async linesCsv(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('accountId', AccountId) accountId: string,
    @Query() query: Record<string, string>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<string> {
    const { lang } = CsvQuery.parse(query);
    const drill = await this.drill.allLines(auth.user.id, spaceId, accountId);
    void reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="cuenta-${drill.account.code}.csv"`)
      .header('cache-control', 'no-store');
    return drillDownCsv(drill, lang as CsvLocale);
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

  /** POST /v1/spaces/:id/transfers — one action, two legs, no income, no expense (FR-027, FR-028). */
  @Post('transfers')
  @HttpCode(HttpStatus.CREATED)
  async transfer(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: TransferDto,
  ): Promise<{ entry: EntryView }> {
    return { entry: await this.ledger.transfer(auth.user, spaceId, requireIdempotencyKey(key), body) };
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
