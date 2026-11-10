import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import { WRITE_OFF_REASONS } from '../db/schema';
import type { ActiveSession } from '../auth/session.service';
import { MonthQueryDto } from '../household/contributions.controller';
import { requireIdempotencyKey } from '../ledger/ledger.controller';
import { Ageing, CustomerView, SalesMonth, SalesService, SaleView } from './sales.service';
import { Requires } from '../commercial/requires';

const Text = (max: number) => z.string().trim().min(1).max(max);
/** Digits only: an RNC has 9, a cédula 11; dashes and spaces are dropped. */
const TaxId = z
  .string()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^([0-9]{9}|[0-9]{11})$/, 'An RNC has 9 digits; a cédula has 11.'));

export const CustomerSchema = z.object({
  name: Text(120),
  taxId: TaxId.optional(),
  email: z.email().max(200).optional(),
  phone: Text(40).optional(),
  address: Text(200).optional(),
  creditTermsDays: z.number().int().min(0).max(365).optional(),
  note: Text(200).optional(),
});
export class CustomerDto extends createZodDto(CustomerSchema) {}

export const CustomerEditSchema = CustomerSchema.partial()
  .extend({ archived: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, { message: 'Change something.' });
export class CustomerEditDto extends createZodDto(CustomerEditSchema) {}

/** Zero is a fine unit price for a free item; the sale as a whole must be worth something. */
const Price = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);

export const PaymentSchema = z.object({
  amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/).optional(),
  discountMinor: z.string().regex(/^(0|[1-9][0-9]{0,15})$/).optional(),
  moneyAccountId: z.uuid(),
  paidOn: z.iso.date().optional(),
  note: Text(200).optional(),
});
export class PaymentDto extends createZodDto(PaymentSchema) {}

export const WriteOffSchema = z.object({
  reason: z.enum(WRITE_OFF_REASONS),
  note: Text(200).optional(),
  writtenOffOn: z.iso.date().optional(),
});
export class WriteOffDto extends createZodDto(WriteOffSchema) {}

export const PromiseSchema = z.object({ promisedOn: z.iso.date().nullable() });
export class PromiseDto extends createZodDto(PromiseSchema) {}

export const AsOfSchema = z.object({ asOf: z.iso.date().optional() });
export class AsOfDto extends createZodDto(AsOfSchema) {}

export const SaleSchema = z.object({
  kind: z.enum(['cash', 'credit']),
  customerId: z.uuid().optional(),
  reference: Text(40).optional(),
  soldOn: z.iso.date().optional(),
  dueOn: z.iso.date().optional(),
  moneyAccountId: z.uuid().optional(),
  note: Text(200).optional(),
  locationId: z.uuid().optional(),
  lines: z
    .array(
      z.object({
        description: Text(120),
        quantity: z.string().trim().max(14),
        unitPriceMinor: Price,
        revenueAccountId: z.uuid().optional(),
        itemId: z.uuid().optional(),
      }),
    )
    .min(1)
    .max(100),
});
export class SaleDto extends createZodDto(SaleSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const Uuid = new ParseUUIDPipe({ version: '4' });

/** US-041: a business's customers and sales. */
@Requires('business')
@Controller('spaces/:id')
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @Get('customers')
  async customers(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ customers: CustomerView[] }> {
    return { customers: await this.sales.listCustomers(auth.user.id, spaceId) };
  }

  @Post('customers')
  @HttpCode(HttpStatus.CREATED)
  async createCustomer(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CustomerDto,
  ): Promise<{ customer: CustomerView }> {
    return { customer: await this.sales.createCustomer(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  @Get('customers/:customerId')
  async customer(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('customerId', Uuid) customerId: string) {
    return this.sales.getCustomer(auth.user.id, spaceId, customerId);
  }

  @Patch('customers/:customerId')
  async editCustomer(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('customerId', Uuid) customerId: string,
    @Body() body: CustomerEditDto,
  ): Promise<{ customer: CustomerView }> {
    return { customer: await this.sales.editCustomer(auth.user, spaceId, customerId, body) };
  }

  @Get('sales')
  async month(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() query: MonthQueryDto): Promise<SalesMonth> {
    return this.sales.month(auth.user.id, spaceId, query.month);
  }

  @Post('sales')
  @HttpCode(HttpStatus.CREATED)
  async record(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: SaleDto,
  ): Promise<{ sale: SaleView }> {
    return { sale: await this.sales.record(auth.user, spaceId, requireIdempotencyKey(key), body) };
  }

  /** US-042: money received against an invoice, in part or in full. */
  @Post('sales/:saleId/payments')
  @HttpCode(HttpStatus.CREATED)
  async pay(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('saleId', Uuid) saleId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: PaymentDto,
  ): Promise<{ sale: SaleView }> {
    return { sale: await this.sales.pay(auth.user, spaceId, saleId, requireIdempotencyKey(key), body) };
  }

  /** US-045: give up on an invoice, with a reason; it leaves the open list and stays in the history. */
  @Post('sales/:saleId/write-off')
  @HttpCode(HttpStatus.OK)
  async writeOff(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('saleId', Uuid) saleId: string,
    @Body() body: WriteOffDto,
  ): Promise<{ sale: SaleView }> {
    return { sale: await this.sales.writeOff(auth.user, spaceId, saleId, body) };
  }

  /** US-043: the customer's promised payment date; null clears it. */
  @Put('sales/:saleId/promise')
  async promise(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('saleId', Uuid) saleId: string,
    @Body() body: PromiseDto,
  ): Promise<{ sale: SaleView }> {
    return { sale: await this.sales.promise(auth.user, spaceId, saleId, body.promisedOn) };
  }

  /** US-043 / FR-088: receivables by how late they are, as of a date (today when absent). */
  @Get('receivables/ageing')
  async ageing(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Query() query: AsOfDto): Promise<Ageing> {
    return this.sales.ageing(auth.user.id, spaceId, query.asOf);
  }

  @Get('sales/:saleId')
  async get(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('saleId', Uuid) saleId: string): Promise<{ sale: SaleView }> {
    return { sale: await this.sales.get(auth.user.id, spaceId, saleId) };
  }
}

