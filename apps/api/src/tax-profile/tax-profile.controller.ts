import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { TAX_ANSWER_OPTIONS } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { checkTaxId, TaxId, TaxIdConfirmed } from '../business/tax-id';
import { Requires } from '../commercial/requires';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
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
class ConfirmDto extends createZodDto(ConfirmSchema) {}
const Id = new ParseUUIDPipe({ version: '4' });

/** E16 / US-085: a business's tax category, from what it says the DGII registered. */
@Requires('business')
@Controller('spaces/:id')
export class TaxProfileController {
  constructor(private readonly tax: TaxProfileService) {}

  @Get('tax-profile')
  async summary(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string): Promise<{ tax: TaxProfileSummary }> {
    return { tax: await this.tax.summary(auth.user.id, spaceId) };
  }

  @Post('tax-determinations')
  async determine(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Headers('idempotency-key') key: string | undefined, @Body() body: AnswersDto): Promise<{ determination: TaxDeterminationView }> {
    return { determination: await this.tax.determine(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Post('tax-profile')
  @HttpCode(HttpStatus.OK)
  async confirm(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Body() body: ConfirmDto): Promise<{ profile: TaxProfileView }> {
    const { taxId, ...rest } = checkTaxId(body);
    return { profile: await this.tax.confirm(auth.user, spaceId, { ...rest, taxId: taxId! }) };
  }
}
