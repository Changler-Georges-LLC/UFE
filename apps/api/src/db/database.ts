import { Global, Inject, Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { ENV, Env } from '../config/env';
import * as schema from './schema';

export type Database = NodePgDatabase<typeof schema>;

/** Injection token for the Drizzle database. */
export const DB = Symbol('DB');

@Injectable()
class DatabaseShutdown implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Database) {}

  async onApplicationShutdown(): Promise<void> {
    const client = (this.db as unknown as { $client: { end?: () => Promise<void> } }).$client;
    await client.end?.();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: DB,
      inject: [ENV],
      useFactory: (env: Env): Database =>
        drizzle(new Pool({ connectionString: env.DATABASE_URL }), { schema }),
    },
    DatabaseShutdown,
  ],
  exports: [DB],
})
export class DatabaseModule {}
