import { AsyncLocalStorage } from 'node:async_hooks';
import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';
import { Observable } from 'rxjs';
import type { AuthedRequest } from '../auth/session.guard';
import { controlRefusal } from './controls';
import type { Database } from './database';
import * as schema from './schema';
import type { SpaceKind } from './schema';

/**
 * US-033 / FR-071: every query a request makes runs as the `ufe_app` role with `app.user_id` set to
 * whoever is asking, so Postgres row-level security decides what is readable — not each query.
 */
export interface RequestConnection {
  readonly db: Database;
  /** Who the database answers as from now on; null is the household itself, or nobody. */
  setUser(userId: string | null): Promise<void>;
  release(): Promise<void>;
}

export abstract class DbConnector {
  /** For work outside any request (start-up). It never sees a private account. */
  abstract readonly root: Database;
  /** A connection for one request, answering as `userId`; who acts and which request, for the audit trail. */
  abstract connect(userId: string | null, context?: AuditContext): Promise<RequestConnection>;
  /**
   * A connection answering as `target` for a stretch of the request: null is the household's view
   * (FR-072) — no member's private account, and no entry that touches one.
   */
  abstract answeringAs(current: RequestConnection, currentUser: string | null, target: string | null, context?: AuditContext): Promise<RequestConnection>;
  abstract close(): Promise<void>;
}

/**
 * US-067 / FR-135: who is acting and in which request. Unlike `app.user_id`, this never changes while a
 * request computes something as the household, so the audit trail always names the person.
 */
export interface AuditContext {
  actorId: string | null;
  requestId: string | null;
}

interface Scope {
  connection: RequestConnection;
  userId: string | null;
  context: AuditContext;
}

const contextSql = (c: AuditContext | undefined) =>
  sql`select set_config('app.actor_id', ${c?.actorId ?? ''}, false), set_config('app.request_id', ${c?.requestId ?? ''}, false)`;

const scopes = new AsyncLocalStorage<Scope>();

/** The `DB` every service injects: whichever connection the current request holds. */
export function scopedDatabase(connector: DbConnector): Database {
  return new Proxy({} as Database, {
    get(_target, prop) {
      const db = scopes.getStore()?.connection.db ?? connector.root;
      const value = Reflect.get(db, prop, db) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(db) : value;
    },
  });
}

/** Opens the request's connection after the session guard knows who is asking, and closes it after. */
@Injectable()
export class RequestDbInterceptor implements NestInterceptor {
  constructor(@Inject(DbConnector) private readonly connector: DbConnector) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = ctx.switchToHttp().getRequest<AuthedRequest & { id?: string }>();
    const userId = request.auth?.user.id ?? null;
    const context: AuditContext = { actorId: userId, requestId: typeof request.id === 'string' ? request.id : null };
    return new Observable((subscriber) => {
      let connection: RequestConnection | undefined;
      let inner: { unsubscribe(): void } | undefined;
      let released = false;
      const release = () => {
        if (released || !connection) return;
        released = true;
        void connection.release();
      };
      this.connector.connect(userId, context).then(
        (opened) => {
          connection = opened;
          scopes.run({ connection, userId, context }, () => {
            inner = next.handle().subscribe({
              next: (value) => subscriber.next(value),
              error: (err: unknown) => {
                // US-046: a refused posting that found a drifted control raises its incident first.
                controlRefusal(err, opened.db).then(
                  (refusal) => {
                    release();
                    subscriber.error(refusal ?? err);
                  },
                  () => {
                    release();
                    subscriber.error(err);
                  },
                );
              },
              complete: () => {
                release();
                subscriber.complete();
              },
            });
          });
        },
        (err: unknown) => subscriber.error(err),
      );
      return () => {
        inner?.unsubscribe();
        release();
      };
    });
  }
}

/** What a service may ask of the request's database identity. */
@Injectable()
export class RequestDb {
  constructor(@Inject(DbConnector) private readonly connector: DbConnector) {}

  /**
   * Runs `fn` against the household's view (FR-072): private accounts, and every entry that touches
   * one, are invisible to it — so a change to a private balance cannot move what it computes.
   */
  asHousehold<T>(fn: () => Promise<T>): Promise<T> {
    return this.answeringAs(null, fn);
  }

  /**
   * FR-072: a figure about the whole space. In a household or a business it is computed as the space
   * sees it, so no member's private account can move it; in a personal space it is all one's own.
   */
  forSpace<T>(kind: SpaceKind, fn: () => Promise<T>): Promise<T> {
    return kind === 'personal' ? fn() : this.asHousehold(fn);
  }

  /** Runs `fn` as one member — what system work (a reminder digest) may show that person, and no more. */
  asUser<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    return this.answeringAs(userId, fn);
  }

  private async answeringAs<T>(target: string | null, fn: () => Promise<T>): Promise<T> {
    const scope = scopes.getStore();
    if (!scope) return fn();
    const connection = await this.connector.answeringAs(scope.connection, scope.userId, target, scope.context);
    try {
      return await scopes.run({ connection, userId: target, context: scope.context }, fn);
    } finally {
      await connection.release();
    }
  }
}

// -------------------------------------------------------------------------------------------------

const setUserSql = (userId: string | null) => sql`select set_config('app.user_id', ${userId ?? ''}, false)`;

/**
 * Production: a pooled client per request, taken on its first query and given back afterwards. Every
 * pooled connection runs as `ufe_app` from the moment it opens.
 */
export class PgConnector extends DbConnector {
  readonly root: Database;

  constructor(private readonly pool: Pool) {
    super();
    pool.on('connect', (client) => {
      void client.query("set role ufe_app; select set_config('app.user_id', '', false), set_config('app.actor_id', '', false), set_config('app.request_id', '', false)");
    });
    this.root = drizzle(pool, { schema });
  }

  async connect(userId: string | null, context?: AuditContext): Promise<RequestConnection> {
    return new LazyPgConnection(this.pool, userId, context);
  }

  async answeringAs(_current: RequestConnection, _currentUser: string | null, target: string | null, context?: AuditContext): Promise<RequestConnection> {
    return new LazyPgConnection(this.pool, target, context);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

/** Takes a client only when the request first touches the database. */
class LazyPgConnection implements RequestConnection {
  readonly db: Database;
  private client?: Promise<PoolClient>;

  constructor(
    private readonly pool: Pool,
    private userId: string | null,
    private readonly context?: AuditContext,
  ) {
    const query = (...args: unknown[]) => this.acquire().then((c) => (c.query as (...a: unknown[]) => Promise<unknown>)(...args));
    this.db = drizzle({ query } as unknown as PoolClient, { schema });
  }

  private acquire(): Promise<PoolClient> {
    this.client ??= this.pool.connect().then(async (c) => {
      await c.query("select set_config('app.user_id', $1, false), set_config('app.actor_id', $2, false), set_config('app.request_id', $3, false)", [
        this.userId ?? '',
        this.context?.actorId ?? '',
        this.context?.requestId ?? '',
      ]);
      return c;
    });
    return this.client;
  }

  async setUser(userId: string | null): Promise<void> {
    this.userId = userId;
    if (this.client) await (await this.client).query("select set_config('app.user_id', $1, false)", [userId ?? '']);
  }

  async release(): Promise<void> {
    if (!this.client) return;
    const c = await this.client;
    this.client = undefined;
    try {
      await c.query("select set_config('app.user_id', '', false), set_config('app.actor_id', '', false), set_config('app.request_id', '', false)");
      c.release();
    } catch (err) {
      c.release(err as Error);
    }
  }
}

/**
 * Tests: PGlite is one connection, so a request holds it for its whole length and sets the role and
 * identity on it; the next request waits. Outside a request it is the table owner, for assertions.
 */
export class SingleConnectionConnector extends DbConnector {
  private queue: Promise<void> = Promise.resolve();

  constructor(readonly root: Database) {
    super();
  }

  async connect(userId: string | null, context?: AuditContext): Promise<RequestConnection> {
    let unlock!: () => void;
    const turn = new Promise<void>((resolve) => (unlock = resolve));
    const previous = this.queue;
    this.queue = previous.then(() => turn);
    await previous;
    const db = this.root;
    await db.execute(sql`set role ufe_app`);
    await db.execute(setUserSql(userId));
    await db.execute(contextSql(context));
    return {
      db,
      setUser: async (id) => {
        await db.execute(setUserSql(id));
      },
      release: async () => {
        try {
          await db.execute(setUserSql(null));
          await db.execute(contextSql(undefined));
          await db.execute(sql`reset role`);
        } finally {
          unlock();
        }
      },
    };
  }

  /** The same connection, answering as `target` until released — then as the asker again. */
  async answeringAs(current: RequestConnection, currentUser: string | null, target: string | null): Promise<RequestConnection> {
    await current.setUser(target);
    return { db: current.db, setUser: current.setUser, release: () => current.setUser(currentUser) };
  }

  async close(): Promise<void> {}
}
