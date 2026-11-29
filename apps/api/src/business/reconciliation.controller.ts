import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { STATEMENT_LINE_STATES, VARIANCE_REASONS } from '../db/schema';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { ImportResult, ImportView, ReconciliationService, ReconciliationView, StatementLineView, BankFeedView } from './reconciliation.service';
import { Requires } from '../commercial/requires';

const Text = (max: number) => z.string().trim().min(1).max(max);
const Signed = z.string().regex(/^(0|-?[1-9][0-9]{0,15})$/);
const NonZero = z.string().regex(/^-?[1-9][0-9]{0,15}$/);

export const ImportSchema = z.object({
  accountId: z.uuid(),
  csv: z.string().min(1).max(500_000),
  fileName: Text(200).optional(),
});
export class ImportDto extends createZodDto(ImportSchema) {}

export const ManualLineSchema = z.object({
  accountId: z.uuid(),
  postedOn: z.iso.date(),
  description: Text(200),
  amountMinor: NonZero,
  reference: Text(60).optional(),
});
export class ManualLineDto extends createZodDto(ManualLineSchema) {}

/** Either match an entry already in the books, or record a new one against another account — exactly one. */
export const ConfirmSchema = z
  .object({ entryId: z.uuid().optional(), counterAccountId: z.uuid().optional(), description: Text(200).optional() })
  .refine((v) => (v.entryId === undefined) !== (v.counterAccountId === undefined), { message: 'Give an entry to match, or an account to record against.' });
export class ConfirmDto extends createZodDto(ConfirmSchema) {}
const RejectSchema = z.object({ entryId: z.uuid() }).strict();
class RejectDto extends createZodDto(RejectSchema) {}

export const ReconcileSchema = z.object({
  accountId: z.uuid(),
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  statementClosingMinor: Signed,
  varianceReason: z.enum(VARIANCE_REASONS).optional(),
  note: Text(200).optional(),
});
export class ReconcileDto extends createZodDto(ReconcileSchema) {}

export const CarrySchema = z.object({ reason: z.enum(VARIANCE_REASONS), note: Text(200).optional() });
export class CarryDto extends createZodDto(CarrySchema) {}

const AccountQuery = z.object({ accountId: z.uuid(), state: z.enum(STATEMENT_LINE_STATES).optional() });
class AccountQueryDto extends createZodDto(AccountQuery) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const Uuid = new ParseUUIDPipe({ version: '4' });

/** US-050: bank statements imported, their lines confirmed, and the account reconciled. */
@Requires('business')
@Controller('spaces/:id')
export class ReconciliationController {
  constructor(private readonly reconciliation: ReconciliationService) {}

  /** FR-100, FR-101: posts nothing; a re-import reports every row as already recorded. */
  @Post('statement-imports')
  @HttpCode(HttpStatus.CREATED)
  async import(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: ImportDto): Promise<ImportResult> {
    return this.reconciliation.import(auth.user, spaceId, body);
  }

  @Get('statement-imports')
  async imports(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() q: AccountQueryDto): Promise<{ imports: ImportView[] }> {
    return { imports: await this.reconciliation.imports(auth.user.id, spaceId, q.accountId) };
  }

  @Get('statement-lines')
  async lines(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() q: AccountQueryDto): Promise<{ lines: StatementLineView[]; feed: BankFeedView }> {
    return { lines: await this.reconciliation.lines(auth.user.id, spaceId, q.accountId, q.state), feed: await this.reconciliation.feed(auth.user.id, spaceId, q.accountId) };
  }

  /** FR-104: an unreadable row entered by hand. */
  @Post('statement-lines')
  @HttpCode(HttpStatus.CREATED)
  async manual(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: ManualLineDto): Promise<{ line: StatementLineView }> {
    return { line: await this.reconciliation.manual(auth.user, spaceId, body) };
  }

  @Post('statement-lines/:lineId/confirm')
  @HttpCode(HttpStatus.OK)
  async confirm(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('lineId', Uuid) lineId: string,
    @Body() body: ConfirmDto,
  ): Promise<{ line: StatementLineView }> {
    const input = body.entryId ? { entryId: body.entryId } : { counterAccountId: body.counterAccountId!, ...(body.description ? { description: body.description } : {}) };
    return { line: await this.reconciliation.confirm(auth.user, spaceId, lineId, input) };
  }

  @Post('statement-lines/:lineId/unmatch')
  @HttpCode(HttpStatus.OK)
  async unmatch(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('lineId', Uuid) lineId: string): Promise<{ line: StatementLineView }> {
    return { line: await this.reconciliation.unmatch(auth.user, spaceId, lineId) };
  }

  /** US-110 / FR-248: "that is not it" — the proposal set aside, for this counterparty from now on. */
  @Post('statement-lines/:lineId/reject')
  @HttpCode(HttpStatus.OK)
  async reject(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('lineId', Uuid) lineId: string, @Body() body: RejectDto): Promise<{ line: StatementLineView }> {
    return { line: await this.reconciliation.reject(auth.user, spaceId, lineId, body.entryId) };
  }

  @Get('reconciliations')
  async reconciliations(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() q: AccountQueryDto): Promise<{ reconciliations: ReconciliationView[] }> {
    return { reconciliations: await this.reconciliation.reconciliationsFor(auth.user.id, spaceId, q.accountId) };
  }

  /** FR-102: the bank's closing balance against the books'; a variance stays unresolved until dealt with. */
  @Post('reconciliations')
  @HttpCode(HttpStatus.CREATED)
  async reconcile(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ReconcileDto,
  ): Promise<{ reconciliation: ReconciliationView }> {
    return { reconciliation: await this.reconciliation.reconcile(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Post('reconciliations/:recId/recheck')
  @HttpCode(HttpStatus.OK)
  async recheck(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('recId', Uuid) recId: string): Promise<{ reconciliation: ReconciliationView }> {
    return { reconciliation: await this.reconciliation.recheck(auth.user, spaceId, recId) };
  }

  @Post('reconciliations/:recId/carry')
  @HttpCode(HttpStatus.OK)
  async carry(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('recId', Uuid) recId: string,
    @Body() body: CarryDto,
  ): Promise<{ reconciliation: ReconciliationView }> {
    return { reconciliation: await this.reconciliation.carry(auth.user, spaceId, recId, body) };
  }
}
