import { Controller, Get, Headers, HttpStatus, Inject, Logger, Module, Res } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import type { FastifyReply } from 'fastify';
import { Public } from '../auth/session.guard';
import { assertInternalToken } from '../common/internal-token';
import { ENV, Env } from '../config/env';
import { ConnectionsModule } from '../connections/connections.module';
import { ConnectionsService } from '../connections/connections.service';
import { DeletionModule } from '../deletion/deletion.module';
import { DeletionService } from '../deletion/deletion.service';
import { EcfModule } from '../ecf/ecf.module';
import { EcfService } from '../ecf/ecf.service';
import { DailyReminderRun } from '../reminders/daily-run';
import { RemindersModule } from '../reminders/reminders.module';

type StepOutcome = { ok: true; result: unknown } | { ok: false; error: string };

/**
 * The daily run, called by Vercel Cron with `Authorization: Bearer <CRON_SECRET>`: what is coming due
 * (US-027), deletions whose delay has passed (US-068), each live connection's read (US-105), and e-CF
 * issued in contingency sent again (US-095). One step
 * failing does not stop the others; the response says which failed, with a 500 so the cron log shows it.
 */
@Controller('internal/cron')
export class CronController {
  private readonly logger = new Logger('Cron');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly reminders: DailyReminderRun,
    private readonly deletions: DeletionService,
    private readonly connections: ConnectionsService,
    private readonly ecf: EcfService,
  ) {}

  @Public()
  @Get('daily')
  async daily(@Headers('authorization') authorization: string | undefined, @Res({ passthrough: true }) reply: FastifyReply): Promise<Record<string, StepOutcome>> {
    assertInternalToken(this.env.INTERNAL_TOKEN, authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : undefined);
    const steps: Record<string, () => Promise<unknown>> = {
      reminders: () => this.reminders.run(),
      deletions: () => this.deletions.runDue(),
      connections: () => this.connections.sync(),
      ecf: () => this.ecf.resendContingent(),
    };
    const outcomes: Record<string, StepOutcome> = {};
    for (const [name, step] of Object.entries(steps)) {
      try {
        outcomes[name] = { ok: true, result: await step() };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(`daily ${name} failed: ${message}`);
        Sentry.captureException(err);
        outcomes[name] = { ok: false, error: message };
      }
    }
    if (Object.values(outcomes).some((o) => !o.ok)) void reply.status(HttpStatus.INTERNAL_SERVER_ERROR);
    return outcomes;
  }
}

@Module({
  imports: [RemindersModule, DeletionModule, ConnectionsModule, EcfModule],
  controllers: [CronController],
})
export class CronModule {}
