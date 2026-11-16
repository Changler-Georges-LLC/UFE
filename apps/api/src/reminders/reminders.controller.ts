import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Post, Put } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession, Public } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { RemindersService } from './reminders.service';
import { EntitlementsService } from '../commercial/entitlements.service';
import { BillingService } from '../commercial/billing.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CreditService } from '../credit/credit.service';

export const PreferencesSchema = z.object({ dueReminders: z.boolean() });
export class PreferencesDto extends createZodDto(PreferencesSchema) {}

/** US-027: the person's own choices about reminders. */
@Controller('me')
export class PreferencesController {
  constructor(private readonly reminders: RemindersService) {}

  @Get('preferences')
  async get(@CurrentSession() auth: ActiveSession): Promise<{ dueReminders: boolean }> {
    return this.reminders.preferences(auth.user);
  }

  @Put('preferences')
  async set(@CurrentSession() auth: ActiveSession, @Body() body: PreferencesDto): Promise<{ dueReminders: boolean }> {
    return this.reminders.setPreferences(auth.user, body);
  }
}

/** Routes the worker calls, never the browser: no session, a shared token instead. */
@Controller('internal')
export class InternalController {
  constructor(
    private readonly reminders: RemindersService,
    private readonly entitlements: EntitlementsService,
    private readonly billing: BillingService,
    private readonly notifications: NotificationsService,
    private readonly credit: CreditService,
  ) {}

  /** POST /v1/internal/reminders/run — the daily coming-due run (US-027). */
  @Public()
  @Post('reminders/run')
  @HttpCode(HttpStatus.OK)
  async run(@Headers('x-internal-token') token: string | undefined): Promise<{ emails: number; items: number; trialReminders: number; charges: number; digests: number; creditExpired: number }> {
    this.reminders.assertInternal(token);
    const sent = await this.reminders.run();
    // US-074 / FR-156: the trial's one reminder rides the same daily run — and (US-076) the charges due today,
    // and (US-084) on Mondays, the week's digests — after the trial and charge notices, so they can be in it.
    return { ...sent, trialReminders: await this.entitlements.remindTrials(), charges: await this.billing.runDue(), digests: await this.notifications.runDigests(), creditExpired: await this.credit.expire() };
  }
}
