import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { MonthQueryDto } from '../household/contributions.controller';
import { AmountMinor, requireIdempotencyKey } from '../ledger/ledger.controller';
import { BillView, PurchasesMonth, PurchasesService, SupplierView } from './purchases.service';
import { Requires } from '../commercial/requires';
import { ItbisField } from './itbis';
import { checkTaxId, TaxId, TaxIdConfirmed } from './tax-id';

const Text = (max: number) => z.string().trim().min(1).max(max);

export const SupplierSchema = z.object({
  name: Text(120),
  taxId: TaxId.optional(),
  taxIdConfirmed: TaxIdConfirmed,
  email: z.email().max(200).optional(),
  phone: Text(40).optional(),
  address: Text(200).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  note: Text(200).optional(),
});
export class SupplierDto extends createZodDto(SupplierSchema) {}

export const SupplierEditSchema = SupplierSchema.partial()
  .extend({ archived: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, { message: 'Change something.' });
export class SupplierEditDto extends createZodDto(SupplierEditSchema) {}

export const BillSchema = z.object({
  supplierId: z.uuid(),
  reference: Text(40).optional(),
  billedOn: z.iso.date().optional(),
  dueOn: z.iso.date().optional(),
  note: Text(200).optional(),
  lines: z
    .array(z.object({ description: Text(120), amountMinor: AmountMinor, expenseAccountId: z.uuid().optional(), itemId: z.uuid().optional(), quantity: z.string().trim().max(14).optional(), itbis: ItbisField }))
    .min(1)
    .max(100),
});
export class BillDto extends createZodDto(BillSchema) {}

export const BillPaymentSchema = z.object({
  amountMinor: AmountMinor.optional(),
  moneyAccountId: z.uuid(),
  paidOn: z.iso.date().optional(),
  note: Text(200).optional(),
});
export class BillPaymentDto extends createZodDto(BillPaymentSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const Uuid = new ParseUUIDPipe({ version: '4' });

/** US-044: a business's suppliers, their bills, and paying them. */
@Requires('business')
@Controller('spaces/:id')
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  @Get('suppliers')
  async suppliers(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ suppliers: SupplierView[] }> {
    return { suppliers: await this.purchases.listSuppliers(auth.user.id, spaceId) };
  }

  @Post('suppliers')
  @HttpCode(HttpStatus.CREATED)
  async createSupplier(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: SupplierDto,
  ): Promise<{ supplier: SupplierView }> {
    return { supplier: await this.purchases.createSupplier(auth.user, spaceId, requireIdempotencyKey(key), checkTaxId(body)) };
  }

  @Get('suppliers/:supplierId')
  async supplier(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('supplierId', Uuid) supplierId: string) {
    return this.purchases.getSupplier(auth.user.id, spaceId, supplierId);
  }

  @Patch('suppliers/:supplierId')
  async editSupplier(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('supplierId', Uuid) supplierId: string,
    @Body() body: SupplierEditDto,
  ): Promise<{ supplier: SupplierView }> {
    return { supplier: await this.purchases.editSupplier(auth.user, spaceId, supplierId, checkTaxId(body)) };
  }

  @Get('bills')
  async month(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() query: MonthQueryDto): Promise<PurchasesMonth> {
    return this.purchases.month(auth.user.id, spaceId, query.month);
  }

  @Post('bills')
  @HttpCode(HttpStatus.CREATED)
  async record(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: BillDto,
  ): Promise<{ bill: BillView }> {
    return { bill: await this.purchases.record(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get('bills/:billId')
  async get(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('billId', Uuid) billId: string): Promise<{ bill: BillView }> {
    return { bill: await this.purchases.get(auth.user.id, spaceId, billId) };
  }

  @Post('bills/:billId/payments')
  @HttpCode(HttpStatus.CREATED)
  async pay(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('billId', Uuid) billId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: BillPaymentDto,
  ): Promise<{ bill: BillView }> {
    return { bill: await this.purchases.pay(auth.user, spaceId, billId, requireIdempotencyKey(key), body) };
  }
}
