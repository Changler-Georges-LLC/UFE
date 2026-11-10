import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Database, DB } from '../db/database';
import { SpacesService } from '../spaces/spaces.service';

export const AUDIT_ACTIONS = ['insert', 'update', 'delete'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEvent {
  id: string;
  seq: number;
  at: string;
  action: AuditAction;
  objectTable: string;
  /** Null when the record belongs to someone else's private account (FR-071): that it changed shows, not what. */
  objectId: string | null;
  hidden: boolean;
  actor: { id: string; email: string } | null;
  requestId: string | null;
  /** SHA-256 of the record as it was before and after: references, never copies of the figures. */
  beforeHash: string | null;
  afterHash: string | null;
  changed: string[] | null;
}

export interface AccessLogEntry {
  id: string;
  at: string;
  who: { id: string; email: string } | null;
  targetKind: 'account' | 'entry' | 'space' | 'seat';
  targetId: string;
  action: string;
  outcome: 'refused' | 'granted' | 'extended' | 'expired' | 'revoked';
  /** For a seat: when it ends, or ended. */
  seatExpiresAt: string | null;
}

export interface AuditQuery {
  object?: string;
  table?: string;
  before?: number;
  limit?: number;
}

/**
 * US-067 / FR-135, FR-136: who changed what, and when. The database writes the trail itself — a
 * trigger on every space table — so no route can forget to; this only reads it, for the owner.
 */
@Injectable()
export class AuditService {
  private privateTables: Promise<Set<string>> | null = null;

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly spaces: SpacesService,
  ) {}

  async list(userId: string, spaceId: string, q: AuditQuery): Promise<{ events: AuditEvent[]; next: number | null }> {
    await this.spaces.requirePermission(userId, spaceId, 'audit.read');
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
    const rows = (
      await this.db.execute(sql`
        select e.id, e.seq, e.at, e.action, e.object_table, e.object_id, e.actor_user_id, u.email, e.request_id, e.before_hash, e.after_hash, e.changed
          from audit_events e left join users u on u.id = e.actor_user_id
         where e.space_id = ${spaceId}
           ${q.object ? sql`and e.object_id = ${q.object}` : sql``}
           ${q.table ? sql`and e.object_table = ${q.table}` : sql``}
           ${q.before ? sql`and e.seq < ${q.before}` : sql``}
         order by e.seq desc
         limit ${limit + 1}
      `)
    ).rows as {
      id: string;
      seq: string | number;
      at: Date | string;
      action: AuditAction;
      object_table: string;
      object_id: string | null;
      actor_user_id: string | null;
      email: string | null;
      request_id: string | null;
      before_hash: string | null;
      after_hash: string | null;
      changed: string[] | null;
    }[];
    const page = rows.slice(0, limit);
    const hidden = await this.unreadable(userId, page);
    return {
      events: page.map((r) => {
        const hide = hidden.has(r.id);
        return {
          id: r.id,
          seq: Number(r.seq),
          at: new Date(r.at).toISOString(),
          action: r.action,
          objectTable: r.object_table,
          objectId: hide ? null : r.object_id,
          hidden: hide,
          actor: r.actor_user_id ? { id: r.actor_user_id, email: r.email ?? '' } : null,
          requestId: r.request_id,
          beforeHash: hide ? null : r.before_hash,
          afterHash: hide ? null : r.after_hash,
          changed: hide ? null : r.changed,
        };
      }),
      next: rows.length > limit ? Number(page.at(-1)!.seq) : null,
    };
  }

  /** The space's access log, newest first — the last 200 entries. */
  async accessLog(userId: string, spaceId: string): Promise<AccessLogEntry[]> {
    await this.spaces.requirePermission(userId, spaceId, 'audit.read');
    const rows = (
      await this.db.execute(sql`
        select a.id, a.at, a.user_id, u.email, a.target_kind, a.target_id, a.action, a.outcome, a.seat_expires_at
          from access_audit a left join users u on u.id = a.user_id
         where a.space_id = ${spaceId}
         order by a.at desc, a.id
         limit 200
      `)
    ).rows as { id: string; at: Date | string; user_id: string | null; email: string | null; target_kind: AccessLogEntry['targetKind']; target_id: string; action: string; outcome: AccessLogEntry['outcome']; seat_expires_at: Date | string | null }[];
    return rows.map((r) => ({
      id: r.id,
      at: new Date(r.at).toISOString(),
      who: r.user_id ? { id: r.user_id, email: r.email ?? '' } : null,
      targetKind: r.target_kind,
      targetId: r.target_id,
      action: r.action,
      outcome: r.outcome,
      seatExpiresAt: r.seat_expires_at ? new Date(r.seat_expires_at).toISOString() : null,
    }));
  }

  /**
   * FR-071 holds here too: a record behind row-level security that the owner cannot read now — a
   * member's private account, an entry that touches one — is shown as changed, but not which or how.
   * What the reader did themselves is always theirs to see.
   */
  private async unreadable(userId: string, page: { id: string; object_table: string; object_id: string | null; actor_user_id: string | null }[]): Promise<Set<string>> {
    const guarded = await this.guardedTables();
    const byTable = new Map<string, string[]>();
    for (const e of page) {
      if (!e.object_id || e.actor_user_id === userId || !guarded.has(e.object_table)) continue;
      byTable.set(e.object_table, [...(byTable.get(e.object_table) ?? []), e.object_id]);
    }
    const readable = new Set<string>();
    for (const [table, ids] of byTable) {
      // Asked as the reader, so Postgres decides; the table name comes from the catalogue, not the request.
      const found = await this.db.execute(sql`select id from ${sql.identifier(table)} where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
      for (const r of found.rows as { id: string }[]) readable.add(`${table}:${r.id}`);
    }
    return new Set(page.filter((e) => e.object_id && byTable.get(e.object_table)?.includes(e.object_id) && !readable.has(`${e.object_table}:${e.object_id}`)).map((e) => e.id));
  }

  /** Tables with row-level security and an `id` column: the ones where a record can be private. */
  private guardedTables(): Promise<Set<string>> {
    this.privateTables ??= this.db
      .execute(sql`
        select c.relname from pg_class c
         where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity and c.relname <> 'audit_events'
           and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'id' and not a.attisdropped)
      `)
      .then((r) => new Set((r.rows as { relname: string }[]).map((x) => x.relname)));
    return this.privateTables;
  }
}
