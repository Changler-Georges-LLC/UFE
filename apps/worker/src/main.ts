import * as Sentry from '@sentry/node';
import { EmailJob, QUEUES } from '@ufe/shared';
import { Queue, Worker } from 'bullmq';
import { loadEnv } from './env';
import { createMailer } from './mailer';
import { REMINDER_JOB, runConnectionSync, runDeletions, runEcfResend, runReminders } from './reminders';
import { renderEmail } from './templates/render';

const env = loadEnv();
if (env.SENTRY_DSN) Sentry.init({ dsn: env.SENTRY_DSN, environment: env.NODE_ENV });

const mailer = createMailer(env);

const emailWorker = new Worker<EmailJob>(
  QUEUES.email,
  async (job) => {
    await mailer.send(renderEmail(job.data));
  },
  { connection: { url: env.REDIS_URL }, concurrency: 5 },
);

emailWorker.on('failed', (job, err) => {
  // The address is left out of logs; the job id is enough to find it.
  console.error(`email job ${job?.id} (${job?.name}) failed: ${err.message}`);
  Sentry.captureException(err);
});

// US-027: once a day, ask the API to send what is coming due — and (US-068) to carry out deletions
// that are due. Off unless both settings are present.
const reminders =
  env.API_URL && env.INTERNAL_TOKEN
    ? (() => {
        const apiUrl = env.API_URL;
        const token = env.INTERNAL_TOKEN;
        const connection = { url: env.REDIS_URL };
        const queue = new Queue(QUEUES.reminders, { connection });
        void queue.upsertJobScheduler(REMINDER_JOB, { pattern: env.REMINDER_CRON, tz: 'America/Santo_Domingo' }, { name: REMINDER_JOB });
        const worker = new Worker(
          QUEUES.reminders,
          async () => {
            const result = await runReminders(apiUrl, token);
            console.log(`reminders: ${result.emails} emails, ${result.items} items`);
            // US-068: deletions whose delay has passed, on the same daily run.
            const deletions = await runDeletions(apiUrl, token);
            console.log(`deletions: ${deletions.completed} completed, ${deletions.blocked} blocked, ${deletions.expired} expired`);
            // US-105: each live connection is read once a day — never one that was revoked or awaits consent.
            const sync = await runConnectionSync(apiUrl, token);
            console.log(`connections: ${sync.read} read, ${sync.facts} facts, ${sync.refused} refused`);
            // US-095: e-CF issued in contingency, sent again; those still not taken wait for the next run.
            const ecf = await runEcfResend(apiUrl, token);
            console.log(`e-CF: ${ecf.resent} resent, ${ecf.answered} answered, ${ecf.waiting} waiting`);
          },
          { connection, concurrency: 1 },
        );
        worker.on('failed', (job, err) => {
          console.error(`reminder run ${job?.id} failed: ${err.message}`);
          Sentry.captureException(err);
        });
        return { queue, worker };
      })()
    : null;
if (!reminders) console.log('reminders are off (API_URL and INTERNAL_TOKEN are not both set)');

async function shutdown(): Promise<void> {
  // Finish in-flight jobs, but never hang forever (e.g. when Redis is unreachable).
  setTimeout(() => process.exit(1), 10_000).unref();
  await Promise.all([emailWorker.close(), reminders?.worker.close(), reminders?.queue.close()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());

console.log(`worker listening on queue "${QUEUES.email}"`);
