import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CREDIT_BUREAUS, CREDIT_ITEM_KINDS, CREDIT_ITEM_STATUSES, CREDIT_RETENTION_MONTHS, DEFAULT_CREDIT_RETENTION_MONTHS } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { CreditRecordView, CreditService } from './credit.service';

const minor = z.string().regex(/^\d{1,15}$/).nullable().default(null);
const ItemSchema = z.object({
  lender: z.string().trim().min(1).max(120),
  kind: z.enum(CREDIT_ITEM_KINDS),
  status: z.enum(CREDIT_ITEM_STATUSES),
  currency: z.enum(['DOP', 'USD']).default('DOP'),
  balanceMinor: minor,
  limitMinor: minor,
  daysLate: z.number().int().min(0).max(3650).nullable().default(null),
});
/** FR-257: there is no field for a score, a verdict or a recommendation — none is accepted, none is kept. */
const RecordSchema = z
  .object({
    bureau: z.enum(CREDIT_BUREAUS),
    bureauName: z.string().trim().max(80).nullable().default(null),
    reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    retainMonths: z.coerce
      .number()
      .int()
      .refine((n) => (CREDIT_RETENTION_MONTHS as readonly number[]).includes(n), 'retainMonths must be 6, 12 or 24')
      .default(DEFAULT_CREDIT_RETENTION_MONTHS),
    note: z.string().trim().max(500).nullable().default(null),
    items: z.array(ItemSchema).max(40).default([]),
  })
  .strict();
class RecordDto extends createZodDto(RecordSchema) {}
const uuid = new ParseUUIDPipe({ version: '4' });

/** E25 / US-112: a person's recorded credit report, in their personal space. */
@Controller('spaces/:spaceId/credit')
export class CreditController {
  constructor(private readonly credit: CreditService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string): Promise<{ records: CreditRecordView[] }> {
    return { records: await this.credit.list(auth.user.id, spaceId) };
  }

  @Get(':recordId')
  async get(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('recordId', uuid) id: string): Promise<{ record: CreditRecordView }> {
    return { record: await this.credit.get(auth.user.id, spaceId, id) };
  }

  @Post()
  async record(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Body() body: RecordDto): Promise<{ record: CreditRecordView }> {
    return { record: await this.credit.record(auth.user.id, spaceId, body) };
  }

  @Delete(':recordId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('recordId', uuid) id: string): Promise<void> {
    await this.credit.remove(auth.user.id, spaceId, id);
  }
}
