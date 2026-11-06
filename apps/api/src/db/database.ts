import { Global, Inject, Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { ENV, Env } from '../config/env';
import { Privacy } from './privacy';
import { DbConnector, PgConnector, RequestDb, RequestDbInterceptor, scopedDatabase } from './request-db';
import * as schema from './schema';

export type Database = NodePgDatabase<typeof schema>;

import { DB } from './token';

export { DB };

@Injectable()
class DatabaseShutdown implements OnApplicationShutdown {
  constructor(@Inject(DbConnector) private readonly connector: DbConnector) {}

  async onApplicationShutdown(): Promise<void> {
    await this.connector.close();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: DbConnector,
      inject: [ENV],
      useFactory: (env: Env): DbConnector =>
        // The application name shows in Postgres logs, so a refused ledger change says who tried.
        new PgConnector(new Pool({ connectionString: env.DATABASE_URL, application_name: 'ufe-api' })),
    },
    { provide: DB, inject: [DbConnector], useFactory: (connector: DbConnector): Database => scopedDatabase(connector) },
    { provide: APP_INTERCEPTOR, useClass: RequestDbInterceptor },
    RequestDb,
    Privacy,
    DatabaseShutdown,
  ],
  exports: [DB, DbConnector, RequestDb, Privacy],
})
export class DatabaseModule {}
