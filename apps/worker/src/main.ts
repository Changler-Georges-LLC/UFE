import * as Sentry from '@sentry/node';
import { EmailJob, QUEUES } from '@ufe/shared';
import { Worker } from 'bullmq';
import { loadEnv } from './env';
import { createMailer } from './mailer';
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

async function shutdown(): Promise<void> {
  // Finish in-flight jobs, but never hang forever (e.g. when Redis is unreachable).
  setTimeout(() => process.exit(1), 10_000).unref();
  await emailWorker.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());

console.log(`worker listening on queue "${QUEUES.email}"`);
