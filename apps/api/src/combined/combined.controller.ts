import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { CombinedService, CombinedView } from './combined.service';

export const CombinedLinkSchema = z.object({ householdAccountId: z.uuid(), businessAccountId: z.uuid(), description: z.string().trim().min(1).max(120) }).strict();
export class CombinedLinkDto extends createZodDto(CombinedLinkSchema) {}

const Day = z.iso.date();

/** E30 / US-128: the household and the business seen together — read, never stored, never moving money. */
@Controller('me/combined')
export class CombinedController {
  constructor(private readonly combined: CombinedService) {}

  @Get()
  async view(@CurrentSession() auth: ActiveSession, @Query('asOf') asOf?: string, @Query('from') from?: string): Promise<CombinedView> {
    if ((asOf && !Day.safeParse(asOf).success) || (from && !Day.safeParse(from).success)) throw new AppError(HttpStatus.BAD_REQUEST, 'period_invalid', 'Dates are YYYY-MM-DD.');
    return this.combined.view(auth.user.id, asOf, from);
  }

  /** FR-300: a claim between the two, declared so it is set aside rather than counted twice. */
  @Post('links')
  @HttpCode(HttpStatus.CREATED)
  async link(@CurrentSession() auth: ActiveSession, @Body() body: CombinedLinkDto): Promise<CombinedView> {
    return this.combined.link(auth.user, body);
  }
}
