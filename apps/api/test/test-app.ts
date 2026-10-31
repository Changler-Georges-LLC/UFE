import 'reflect-metadata';
import { PGlite } from '@electric-sql/pglite';
import { Test } from '@nestjs/testing';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { EmailJob } from '@ufe/shared';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { AppModule } from '../src/app.module';
import { configureApp, fastifyAdapter } from '../src/app';
import { Clock } from '../src/common/clock';
import { ENV, Env, loadEnv } from '../src/config/env';
import { Database, DB } from '../src/db/database';
import { MIGRATIONS_FOLDER } from '../src/db/migrate';
import * as schema from '../src/db/schema';
import { MailQueue } from '../src/mail/mail-queue';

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

export class FakeMailQueue extends MailQueue {
  readonly jobs: EmailJob[] = [];
  async enqueue(job: EmailJob): Promise<void> {
    this.jobs.push(job);
  }
}

/** Real defaults from the schema, so tests run with the same limits as production. */
export const TEST_ENV: Env = loadEnv({
  NODE_ENV: 'test',
  PORT: '4000',
  DATABASE_URL: 'postgres://unused',
  REDIS_URL: 'redis://unused',
  WEB_URL: 'https://app.ufe.test',
});

export interface TestApp {
  app: NestFastifyApplication;
  db: Database;
  pg: PGlite;
  clock: FakeClock;
  mail: FakeMailQueue;
  close(): Promise<void>;
}

/** The real application over an in-process Postgres with the real migrations applied. */
export async function createTestApp(): Promise<TestApp> {
  const pg = new PGlite();
  const pgDb = drizzle(pg, { schema });
  await migrate(pgDb, { migrationsFolder: MIGRATIONS_FOLDER });
  const db = pgDb as unknown as Database;

  const clock = new FakeClock();
  const mail = new FakeMailQueue();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV)
    .useValue(TEST_ENV)
    .overrideProvider(DB)
    .useValue(db)
    .overrideProvider(Clock)
    .useValue(clock)
    .overrideProvider(MailQueue)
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
