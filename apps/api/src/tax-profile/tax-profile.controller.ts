import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { TAX_ANSWER_OPTIONS, TAX_OBLIGATIONS, TAX_QUESTIONS } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AppError } from '../common/errors';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { checkTaxId, TaxId, TaxIdConfirmed } from '../business/tax-id';
import { Requires } from '../commercial/requires';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { DeclarationDraftsService, DeclarationDraftView } from './declaration-drafts.service';
import { TaxClaimsService, TaxClaimView } from './tax-claims.service';
import { TAX_CLAIM_STATES } from '../db/schema';
import { CompletionView, TaxCalendar, TaxCalendarService } from './tax-calendar.service';
import { ItbisEstimate, TaxEstimateService } from './tax-estimate.service';
import { TaxDeterminationView, TaxProfileService, TaxProfileSummary, TaxProfileView } from './tax-profile.service';

const AnswersSchema = z.object({
  legal_form: z.enum(TAX_ANSWER_OPTIONS.legal_form),
  regime: z.enum(TAX_ANSWER_OPTIONS.regime),
  itbis: z.enum(TAX_ANSWER_OPTIONS.itbis),
});
class AnswersDto extends createZodDto(AnswersSchema) {}
const ConfirmSchema = z.object({
  determinationId: z.uuid(),
  taxId: TaxId,
  taxIdConfirmed: TaxIdConfirmed,
  activity: z.string().trim().max(200).optional(),
  effectiveFrom: z.iso.date(),
});
const ReviseSchema = z.object({ question: z.enum(TAX_QUESTIONS), answer: z.string().min(1).max(40) });
class ReviseDto extends createZodDto(ReviseSchema) {}
class ConfirmDto extends createZodDto(ConfirmSchema) {}
const YearSchema = z.object({ year: z.coerce.number().int().min(2000).max(2100) });
class YearDto extends createZodDto(YearSchema) {}
const PeriodSchema = z.object({ period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/) });
class PeriodDto extends createZodDto(PeriodSchema) {}
const CompletionSchema = z.object({ obligation: z.enum(TAX_OBLIGATIONS), period: z.string().min(4).max(21), completedOn: z.iso.date(), note: z.string().trim().max(200).optional() });
class CompletionDto extends createZodDto(CompletionSchema) {}
const DraftSchema = z.object({ obligation: z.literal('it1'), period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/) });
class DraftDto extends createZodDto(DraftSchema) {}
const LangSchema = z.object({ lang: z.enum(['es', 'en', 'fr']).default('es') });
class LangDto extends createZodDto(LangSchema) {}
const ClaimSchema = z.object({
  obligation: z.literal('it1'),
  period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/),
  amountMinor: z.string().regex(/^[1-9][0-9]{0,14}$/),
  draftId: z.uuid().optional(),
  note: z.string().trim().max(500).optional(),
  startedOn: z.iso.date().optional(),
});
class ClaimDto extends createZodDto(ClaimSchema) {}
const ReportSchema = z.object({
  state: z.enum(TAX_CLAIM_STATES),
  reportedOn: z.iso.date(),
  note: z.string().trim().max(500).optional(),
  reason: z.string().trim().max(500).optional(),
  disputeRoute: z.string().trim().max(300).optional(),
});
class ReportDto extends createZodDto(ReportSchema) {}
const headerDay = (v: string | undefined): string => {
  if (!v || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v)) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'x-reported-on is a date.');
  return v;
};
const headerText = (v: string | undefined): string | undefined => {
  if (v === undefined) return undefined;
  try {
    return decodeURIComponent(v);
  } catch {
    throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Headers must be URI-encoded.');
  }
};
const Id = new ParseUUIDPipe({ version: '4' });

/** E16 / US-085: a business's tax category, from what it says the DGII registered. */
@Requires('business')
@Controller('spaces/:id')
export class TaxProfileController {
  constructor(
    private readonly tax: TaxProfileService,
    private readonly calendar: TaxCalendarService,
    private readonly estimates: TaxEstimateService,
    private readonly drafts: DeclarationDraftsService,
    private readonly claims: TaxClaimsService,
  ) {}

  /** E18 / US-092: balance-in-favour claims — what the taxpayer reported, with no ledger effect (FR-195). */
  @Get('tax-claims')
  async listClaims(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string): Promise<{ claims: TaxClaimView[] }> {
    return { claims: await this.claims.list(auth.user.id, spaceId) };
  }

  @Post('tax-claims')
  async openClaim(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Headers('idempotency-key') key: string | undefined, @Body() body: ClaimDto): Promise<{ claim: TaxClaimView }> {
    return { claim: await this.claims.open(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** FR-193, FR-196: the next state as the taxpayer reports it; a rejection carries their reason. */
  @Post('tax-claims/:claimId/states')
  @HttpCode(HttpStatus.OK)
  async reportClaim(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('claimId', Id) claimId: string, @Body() body: ReportDto): Promise<{ claim: TaxClaimView }> {
    return { claim: await this.claims.report(auth.user, spaceId, claimId, body) };
  }

  /** FR-194: the file itself is the body; its date and note come in headers. */
  @Post('tax-claims/:claimId/documents')
  @HttpCode(HttpStatus.OK)
  async attachClaim(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Id) spaceId: string,
    @Param('claimId', Id) claimId: string,
    @Headers('content-type') contentType: string | undefined,
    @Headers('x-filename') filename: string | undefined,
    @Headers('x-reported-on') reportedOn: string | undefined,
    @Headers('x-note') note: string | undefined,
    @Body() body: unknown,
  ): Promise<{ claim: TaxClaimView }> {
    return { claim: await this.claims.attach(auth.user, spaceId, claimId, { body, contentType, filename: headerText(filename) }, { reportedOn: headerDay(reportedOn), note: headerText(note) }) };
  }

  @Get('tax-claims/:claimId/events/:eventId/file')
  async claimFile(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('claimId', Id) claimId: string, @Param('eventId', Id) eventId: string, @Res({ passthrough: true }) reply: FastifyReply): Promise<Buffer> {
    const doc = await this.claims.file(auth.user.id, spaceId, claimId, eventId);
    void reply
      .header('content-type', doc.contentType)
      .header('content-length', String(doc.sizeBytes))
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(doc.filename)}`)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=31536000, immutable');
    return doc.content;
  }

  /**
   * E18 / US-091: a declaration draft with its evidence. There is deliberately no route that submits,
   * files or sends a draft anywhere (FR-189, AC-18.4): the taxpayer files it themself.
   */
  @Post('declaration-drafts')
  async createDraft(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Headers('idempotency-key') key: string | undefined, @Body() body: DraftDto): Promise<{ draft: DeclarationDraftView }> {
    return { draft: await this.drafts.create(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get('declaration-drafts')
  async listDrafts(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string): Promise<{ drafts: DeclarationDraftView[] }> {
    return { drafts: await this.drafts.list(auth.user.id, spaceId) };
  }

  @Get('declaration-drafts/:draftId')
  async draft(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('draftId', Id) id: string): Promise<{ draft: DeclarationDraftView }> {
    return { draft: await this.drafts.get(auth.user.id, spaceId, id) };
  }

  /** FR-192: the structured file for a preparer, labelled a draft. */
  @Get('declaration-drafts/:draftId/export.json')
  async draftJson(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('draftId', Id) id: string, @Res({ passthrough: true }) reply: FastifyReply): Promise<Record<string, unknown>> {
    const out = await this.drafts.json(auth.user.id, spaceId, id);
    void reply.header('content-disposition', `attachment; filename="borrador-it1-${id.slice(0, 8)}.json"`).header('cache-control', 'private, no-store');
    return out;
  }

  /** FR-192, AC-18.1: the PDF for a professional; the not-a-filing statement is on every page. */
  @Get('declaration-drafts/:draftId/export.pdf')
  async draftPdf(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('draftId', Id) id: string, @Query() q: LangDto, @Res({ passthrough: true }) reply: FastifyReply): Promise<Buffer> {
    const pdf = await this.drafts.pdf(auth.user.id, spaceId, id, q.lang);
    void reply
      .header('content-type', 'application/pdf')
      .header('content-length', String(pdf.length))
      .header('content-disposition', `attachment; filename="borrador-it1-${id.slice(0, 8)}.pdf"`)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store');
    return pdf;
  }

  /** FR-188: the taxpayer reports an obligation done outside UFE; the record says it is their report. */
  @Post('tax-calendar/completions')
  @HttpCode(HttpStatus.OK)
  async complete(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Body() body: CompletionDto): Promise<{ completion: CompletionView }> {
    return { completion: await this.calendar.complete(auth.user, spaceId, body) };
  }

  /** E17 / US-089 / FR-182: a month's IT-1 estimate in six components, always labelled an estimate. */
  @Get('tax-estimates/it1')
  async itbisEstimate(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Query() q: PeriodDto): Promise<{ estimate: ItbisEstimate }> {
    return { estimate: await this.estimates.itbis(auth.user.id, spaceId, q.period) };
  }

  /** E17 / US-088: the year's obligations with their statutory dates, each citing its rule (FR-179). */
  @Get('tax-calendar')
  async taxCalendar(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Query() q: YearDto): Promise<{ calendar: TaxCalendar }> {
    return { calendar: await this.calendar.calendar(auth.user.id, spaceId, q.year) };
  }

  @Get('tax-profile')
  async summary(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string): Promise<{ tax: TaxProfileSummary }> {
    return { tax: await this.tax.summary(auth.user.id, spaceId) };
  }

  @Post('tax-determinations')
  async determine(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Headers('idempotency-key') key: string | undefined, @Body() body: AnswersDto): Promise<{ determination: TaxDeterminationView }> {
    return { determination: await this.tax.determine(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** US-087 / FR-175: one determination with every answer and the rule row behind it. */
  @Get('tax-determinations/:determinationId')
  async determination(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('determinationId', Id) id: string): Promise<{ determination: TaxDeterminationView }> {
    return { determination: await this.tax.determination(auth.user.id, spaceId, id) };
  }

  /** AC-16.2: change one answer; the result is a new determination linked to this one. */
  @Post('tax-determinations/:determinationId/revise')
  async revise(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Id) spaceId: string,
    @Param('determinationId', Id) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: ReviseDto,
  ): Promise<{ determination: TaxDeterminationView }> {
    return { determination: await this.tax.revise(auth.user, spaceId, id, requireIdempotencyKey(key), body) };
  }

  @Post('tax-profile')
  @HttpCode(HttpStatus.OK)
  async confirm(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Body() body: ConfirmDto): Promise<{ profile: TaxProfileView }> {
    const { taxId, ...rest } = checkTaxId(body);
    return { profile: await this.tax.confirm(auth.user, spaceId, { ...rest, taxId: taxId! }) };
  }
}
