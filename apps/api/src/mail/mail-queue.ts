import { Inject, Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { EmailJob, QUEUES } from '@ufe/shared';
import { Queue } from 'bullmq';
import { ENV, Env } from '../config/env';

/** Hands an email to the worker. The API never talks to the mail provider directly. */
export abstract class MailQueue {
  abstract enqueue(job: EmailJob): Promise<void>;
}

@Injectable()
export class BullMqMailQueue extends MailQueue implements OnApplicationShutdown {
  private readonly queue: Queue<EmailJob>;

  constructor(@Inject(ENV) env: Env) {
    super();
    this.queue = new Queue<EmailJob>(QUEUES.email, {
      connection: { url: env.REDIS_URL },
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: 1_000,
        removeOnFail: 5_000,
      },
    });
  }

  async enqueue(job: EmailJob): Promise<void> {
    await this.queue.add(job.kind, job);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}

@Module({
  providers: [{ provide: MailQueue, useClass: BullMqMailQueue }],
  exports: [MailQueue],
})
export class MailModule {}
