import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { Test } from '@nestjs/testing';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { EmailJob } from '@ufe/shared';
import { drizzle } from 'drizzle-orm/pglite';
import { inject } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp, fastifyAdapter } from '../src/app';
import { Clock } from '../src/common/clock';
import { ENV, Env, loadEnv } from '../src/config/env';
import { Database } from '../src/db/database';
import { DbConnector, SingleConnectionConnector } from '../src/db/request-db';
import * as schema from '../src/db/schema';
import { Mailer } from '../src/mail/mailer';
import { renderEmail } from '../src/mail/templates/render';

export class FakeClock extends Clock {
  constructor(private current = new Date('2026-11-14T15:00:00Z')) {
    super();
  }
  now(): Date {
    return new Date(this.current);
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

/** Keeps every email instead of sending it, after rendering it, so a job no template can render fails the test. */
export class FakeMailer extends Mailer {
  readonly jobs: EmailJob[] = [];
  /** Addresses the provider refuses, as Resend does before a domain is verified. */
  readonly refuse = new Set<string>();
  async send(job: EmailJob): Promise<void> {
    renderEmail(job);
    if (this.refuse.has(job.to)) throw new Error('the provider refused this recipient');
    this.jobs.push(job);
  }
}

/** Real defaults from the schema, so tests run with the same limits as production. */
export const TEST_ENV: Env = loadEnv({
  NODE_ENV: 'test',
  PORT: '4000',
  DATABASE_URL: 'postgres://unused',
  WEB_URL: 'https://app.ufe.test',
});

export interface TestApp {
  app: NestFastifyApplication;
  db: Database;
  pg: PGlite;
  clock: FakeClock;
  mail: FakeMailer;
  close(): Promise<void>;
}

let migratedDataDir: Blob | undefined;

/**
 * The real application over its own in-process Postgres with the real migrations applied.
 * Each call loads a fresh copy of the database migrated once in global-setup.ts, so tests never share rows.
 */
export async function createTestApp(env: Partial<Env> = {}): Promise<TestApp> {
  migratedDataDir ??= new Blob([readFileSync(inject('migratedDataDir'))]);
  const pg = await PGlite.create({ loadDataDir: migratedDataDir });
  const db = drizzle(pg, { schema }) as unknown as Database;

  const clock = new FakeClock();
  const mail = new FakeMailer();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV)
    .useValue({ ...TEST_ENV, ...env })
    .overrideProvider(DbConnector)
    .useValue(new SingleConnectionConnector(db))
    .overrideProvider(Clock)
    .useValue(clock)
    .overrideProvider(Mailer)
    .useValue(mail)
    .compile();

  const app = await configureApp(moduleRef.createNestApplication<NestFastifyApplication>(fastifyAdapter()));
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  return {
    app,
    db,
    pg,
    clock,
    mail,
    async close() {
      await app.close();
      await pg.close();
    },
  };
}
