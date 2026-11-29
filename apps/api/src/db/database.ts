import { Global, Inject, Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { ENV, Env } from '../config/env';
import { poolConfig } from './pool-config';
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
      useFactory: (env: Env): DbConnector => new PgConnector(new Pool(poolConfig(env.DATABASE_URL, env.DATABASE_CA_CERT, env.DATABASE_POOL_MAX))),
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
