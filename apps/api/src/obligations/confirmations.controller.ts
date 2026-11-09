import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { PaymentConfirmation, PaymentConfirmationsService } from './confirmations.service';
import { DueInstance } from './instances';

const RecordSchema = z
  .object({
    obligationId: z.uuid(),
    scheduledOn: z.iso.date(),
    /** Optional: post the purchase from this account too. Without it, the bill is settled and nothing is posted. */
    paymentAccountId: z.uuid().optional(),
  })
  .strict();
class RecordDto extends createZodDto(RecordSchema) {}

const Id = new ParseUUIDPipe({ version: '4' });

/**
 * US-116 / AC-26.1: payment confirmations are read and recorded — nothing more. There is deliberately no
 * route here to make, change, cancel or retry a payment; a test checks the whole API for one.
 */
@Controller('spaces/:spaceId/payment-confirmations')
export class PaymentConfirmationsController {
  constructor(private readonly confirmations: PaymentConfirmationsService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('spaceId', Id) spaceId: string): Promise<{ confirmations: PaymentConfirmation[] }> {
    return { confirmations: await this.confirmations.list(auth.user.id, spaceId) };
  }

  @Post(':factId/record')
  @HttpCode(HttpStatus.OK)
  async record(
    @CurrentSession() auth: ActiveSession,
    @Param('spaceId', Id) spaceId: string,
    @Param('factId', Id) factId: string,
    @Body() body: RecordDto,
  ): Promise<{ instance: DueInstance }> {
    return { instance: await this.confirmations.record(auth.user, spaceId, factId, body) };
  }
}
