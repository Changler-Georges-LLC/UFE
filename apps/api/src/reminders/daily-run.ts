import { Injectable } from '@nestjs/common';
import { BillingService } from '../commercial/billing.service';
import { EntitlementsService } from '../commercial/entitlements.service';
import { CreditService } from '../credit/credit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RemindersService } from './reminders.service';

export interface ReminderRunResult {
  emails: number;
  items: number;
  trialReminders: number;
  charges: number;
  digests: number;
  creditExpired: number;
}

/** US-027: everything the daily run sends or settles, in the order it must happen. */
@Injectable()
export class DailyReminderRun {
  constructor(
    private readonly reminders: RemindersService,
    private readonly entitlements: EntitlementsService,
    private readonly billing: BillingService,
    private readonly notifications: NotificationsService,
    private readonly credit: CreditService,
  ) {}

  async run(): Promise<ReminderRunResult> {
    const sent = await this.reminders.run();
    // US-074 / FR-156: the trial's one reminder rides the same daily run — and (US-076) the charges due today,
    // and (US-084) on Mondays, the week's digests — after the trial and charge notices, so they can be in it.
    return { ...sent, trialReminders: await this.entitlements.remindTrials(), charges: await this.billing.runDue(), digests: await this.notifications.runDigests(), creditExpired: await this.credit.expire() };
  }
}
