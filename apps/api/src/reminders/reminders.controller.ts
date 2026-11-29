import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Post, Put } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession, Public } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { DailyReminderRun, ReminderRunResult } from './daily-run';
import { RemindersService } from './reminders.service';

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

/** Internal routes, never the browser: no session, a shared token instead. */
@Controller('internal')
export class InternalController {
  constructor(
    private readonly reminders: RemindersService,
    private readonly daily: DailyReminderRun,
  ) {}

  /** POST /v1/internal/reminders/run — the daily coming-due run (US-027), for an operator to start by hand. */
  @Public()
  @Post('reminders/run')
  @HttpCode(HttpStatus.OK)
  async run(@Headers('x-internal-token') token: string | undefined): Promise<ReminderRunResult> {
    this.reminders.assertInternal(token);
    return this.daily.run();
  }
}
