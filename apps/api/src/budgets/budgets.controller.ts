import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { BudgetMonth, BudgetsService } from './budgets.service';
import { Requires } from '../commercial/requires';

/** A budget may be zero ("nothing for this"), never negative; whole minor units as a string. */
const BudgetAmount = z.string().regex(/^(0|[1-9][0-9]{0,15})$/, 'A whole number of minor units, as a string');

export const BudgetSchema = z.object({ amountMinor: BudgetAmount, rollover: z.boolean().optional() });
export class BudgetDto extends createZodDto(BudgetSchema) {}

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const MonthQuery = z.object({ month: Month.optional() });
const SpaceId = new ParseUUIDPipe({ version: '4' });
const CategoryId = new ParseUUIDPipe({ version: '4' });

function month(value: string): string {
  if (!Month.safeParse(value).success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'A month is YYYY-MM.');
  return value;
}

@Requires('budgets')
@Controller('spaces/:id/budgets')
export class BudgetsController {
  constructor(private readonly budgets: BudgetsService) {}

  /** GET /v1/spaces/:id/budgets?month=YYYY-MM — AC-04.6: budget, committed, discretionary and actual. */
  @Get()
  async read(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Query() query: Record<string, string>,
  ): Promise<BudgetMonth> {
    const parsed = MonthQuery.safeParse(query);
    if (!parsed.success) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'A month is YYYY-MM.', parsed.error.issues);
    return this.budgets.month(auth.user.id, spaceId, parsed.data.month);
  }

  /** PUT /v1/spaces/:id/budgets/:month/:categoryId — set or change one category's budget. */
  @Put(':month/:categoryId')
  async set(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('month') m: string,
    @Param('categoryId', CategoryId) categoryId: string,
    @Body() body: BudgetDto,
  ): Promise<BudgetMonth> {
    return this.budgets.set(auth.user, spaceId, month(m), categoryId, body);
  }

  @Delete(':month/:categoryId')
  async remove(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('month') m: string,
    @Param('categoryId', CategoryId) categoryId: string,
  ): Promise<BudgetMonth> {
    return this.budgets.remove(auth.user, spaceId, month(m), categoryId);
  }

  /** POST /v1/spaces/:id/budgets/:month/copy — start the month from last month's budgets. */
  @Post(':month/copy')
  @HttpCode(HttpStatus.OK)
  async copy(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('month') m: string,
  ): Promise<BudgetMonth & { copied: number }> {
    return this.budgets.copyPrevious(auth.user, spaceId, month(m));
  }
}
