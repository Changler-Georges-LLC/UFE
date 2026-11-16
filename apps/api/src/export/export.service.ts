import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { freshnessOf } from '@ufe/shared';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, assets, attachments, attachmentVersions, connectionFacts, connections, documents, journalEntries, journalLines, memberships, obligations, spaces } from '../db/schema';
import { zip, type ZipFile } from '../documents/zip';
import { minorToDecimal, safeText } from '../ledger/csv';
import { SpacesService } from '../spaces/spaces.service';

/** Never exported: who can sign in and how is not data about money, and is no one else's business. */
const NEVER = new Set(['users', 'sessions', 'auth_attempts', 'email_verification_tokens', 'password_reset_tokens', 'spaces', 'connection_credentials']);
/** Columns that hold a secret wherever they appear. */
const SECRET = /token|password/i;

export const CSV_ENTITIES = ['accounts', 'entries', 'obligations', 'assets', 'documents', 'provider_facts'] as const;
export type CsvEntity = (typeof CSV_ENTITIES)[number];

export interface TableInfo {
  name: string;
  /** The SQL condition that keeps a row of this table inside the space: its own space_id, or its parent's. */
  scope: string;
  columns: string[];
  /** Single-column foreign keys: this table's column → the table it points at. */
  references: Record<string, string>;
  /** Columns Postgres numbers itself (GENERATED ALWAYS AS IDENTITY). */
  identity: string[];
}

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const cell = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
const csv = (rows: string[][]) => Buffer.from(`﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`, 'utf8');
const safeName = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80) || 'documento';
const slug = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'espacio';

/**
 * US-065 / FR-131, FR-133, FR-134, AC-12.2: everything a person keeps in UFE, taken with them. Every
 * table that belongs to a space — found from the database itself, so a new table is never left out —
 * each row exactly as stored, one JSON object per line; every document as its own file; a CSV per
 * main entity for a spreadsheet; and a manifest with each file's SHA-256. Free, ungated, and only what
 * the person exporting may see.
 */
@Injectable()
export class ExportService {
  private tables: Promise<TableInfo[]> | null = null;
  /** NEVER, for the restore that reads these archives back. */
  static readonly NEVER = NEVER;

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  /** One space, as an archive. */
  async space(userId: string, spaceId: string, names: Record<string, string> = {}): Promise<{ archive: Buffer; filename: string }> {
    const files = await this.spaceFiles(userId, spaceId, names, '');
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = this.today(space.timezone);
    return { archive: zip(files, this.clock.now()), filename: `ufe-${space.kind}-${space.name ? `${slug(space.name)}-` : ''}${today}.zip` };
  }

  /** Every space the person belongs to, one folder each. */
  async everything(userId: string, names: Record<string, string> = {}): Promise<{ archive: Buffer; filename: string }> {
    const mine = await this.db
      .select({ id: spaces.id, kind: spaces.kind, name: spaces.name })
      .from(memberships)
      .innerJoin(spaces, eq(spaces.id, memberships.spaceId))
      .where(and(eq(memberships.userId, userId), eq(memberships.status, 'active')))
      .orderBy(asc(spaces.createdAt));
    const files: ZipFile[] = [];
    for (const s of mine) files.push(...(await this.spaceFiles(userId, s.id, names, `${s.kind}-${s.name ? `${slug(s.name)}-` : ''}${s.id.slice(0, 8)}/`)));
    return { archive: zip(files, this.clock.now()), filename: `ufe-todo-${new Date(this.clock.now()).toISOString().slice(0, 10)}.zip` };
  }

  /** FR-134: one entity as a spreadsheet. */
  async csv(userId: string, spaceId: string, entity: CsvEntity, names: Record<string, string> = {}): Promise<Buffer> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return this.csvOf(spaceId, entity, names);
  }

  private async spaceFiles(userId: string, spaceId: string, names: Record<string, string>, prefix: string): Promise<ZipFile[]> {
    // The id is written into the generated SQL below, so it must be exactly a UUID.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(spaceId)) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Bad space id.');
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const [row] = await this.db.select().from(spaces).where(eq(spaces.id, spaceId));
    const files: ZipFile[] = [];
    const tables: { name: string; rows: number; file: string }[] = [];
    for (const t of await this.schema()) {
      const keep = t.columns.filter((c) => SECRET.test(c) || (t.name === 'documents' && c === 'content'));
      // Each row as Postgres writes it: big numbers stay exact, nothing passes through a float.
      const result = await this.db.execute(
        sql.raw(`select (to_jsonb(t) - array[${keep.map((c) => `'${c}'`).join(',') || "''"}]::text[])::text as row from "${t.name}" t where ${t.scope.replaceAll('$space', `'${spaceId}'`)} order by 1`),
      );
      const lines = (result.rows as { row: string }[]).map((r) => r.row);
      if (lines.length === 0) continue;
      const file = `data/${t.name}.ndjson`;
      files.push({ path: `${prefix}${file}`, data: Buffer.from(`${lines.join('\n')}\n`, 'utf8') });
      tables.push({ name: t.name, rows: lines.length, file });
    }

    // Every document's bytes, once each, checked against the hash it was stored under.
    const docs = await this.db
      .select({ id: documents.id, sha256: documents.sha256, filename: documents.filename, contentType: documents.contentType, sizeBytes: documents.sizeBytes, content: documents.content })
      .from(documents)
      .where(eq(documents.spaceId, spaceId))
      .orderBy(asc(documents.createdAt));
    const docFiles = docs.map((d) => {
      if (sha(d.content) !== d.sha256) throw new AppError(HttpStatus.INTERNAL_SERVER_ERROR, 'document_corrupt', 'A stored document no longer matches its checksum.', { documentId: d.id });
      return { path: `documents/${d.id}_${safeName(d.filename)}`, data: d.content, meta: d };
    });
    for (const d of docFiles) files.push({ path: `${prefix}${d.path}`, data: d.data });

    for (const entity of CSV_ENTITIES) files.push({ path: `${prefix}csv/${entity}.csv`, data: await this.csvOf(spaceId, entity, names) });

    // US-066 checks a re-import against these: what every account holds, and what every document is.
    const balances = await this.db.execute(sql`
      select a.id, a.code, coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end), 0)::text as balance
        from accounts a left join journal_lines l on l.account_id = a.id
       where a.space_id = ${spaceId} group by a.id, a.code order by a.code
    `);
    const manifest = {
      format: 'ufe-export-1',
      exportedAt: this.clock.now().toISOString(),
      space: {
        id: space.id,
        kind: space.kind,
        name: space.name,
        functionalCurrency: space.functionalCurrency,
        timezone: space.timezone,
        fiscalYearStartMonth: row!.fiscalYearStartMonth,
        createdAt: row!.createdAt.toISOString(),
      },
      tables,
      balances: (balances.rows as { id: string; code: string; balance: string }[]).map((b) => ({ accountId: b.id, code: b.code, balanceMinor: b.balance })),
      documents: docFiles.map((d) => ({ id: d.meta.id, path: d.path, filename: d.meta.filename, contentType: d.meta.contentType, sizeBytes: d.meta.sizeBytes, sha256: d.meta.sha256 })),
      files: files.map((f) => ({ path: f.path.slice(prefix.length), sizeBytes: f.data.length, sha256: sha(f.data) })),
    };
    return [{ path: `${prefix}manifest.json`, data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') }, ...files];
  }

  private async csvOf(spaceId: string, entity: CsvEntity, names: Record<string, string>): Promise<Buffer> {
    const nameOf = (a: { name: string | null; templateKey: string | null; code: string }) => a.name ?? (a.templateKey ? names[a.templateKey] : undefined) ?? a.code;
    if (entity === 'accounts') {
      const rows = await this.db.execute(sql`
        select a.code, a.name, a.template_key, a.type, a.money_kind, a.is_group, (a.archived_at is not null) as archived,
               coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end), 0)::text as balance
          from accounts a left join journal_lines l on l.account_id = a.id
         where a.space_id = ${spaceId} group by a.id order by a.code
      `);
      return csv([
        ['code', 'name', 'type', 'money_kind', 'group', 'archived', 'balance_debit_positive'],
        ...(rows.rows as { code: string; name: string | null; template_key: string | null; type: string; money_kind: string | null; is_group: boolean; archived: boolean; balance: string }[]).map((r) => [
          r.code,
          safeText(nameOf({ name: r.name, templateKey: r.template_key, code: r.code })),
          r.type,
          r.money_kind ?? '',
          r.is_group ? 'yes' : 'no',
          r.archived ? 'yes' : 'no',
          minorToDecimal(r.balance),
        ]),
      ]);
    }
    if (entity === 'entries') {
      const rows = await this.db
        .select({ date: journalEntries.entryDate, id: journalEntries.id, description: journalEntries.description, source: journalEntries.source, lineNo: journalLines.lineNo, direction: journalLines.direction, amount: journalLines.amountMinor, code: accounts.code, name: accounts.name, templateKey: accounts.templateKey, currency: journalEntries.currency })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
        .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
        .where(eq(journalEntries.spaceId, spaceId))
        .orderBy(asc(journalEntries.entryDate), asc(journalEntries.createdAt), asc(journalLines.lineNo));
      return csv([
        ['date', 'entry_id', 'description', 'source', 'line', 'account_code', 'account', 'debit', 'credit', 'currency'],
        ...rows.map((r) => [r.date, r.id, safeText(r.description), r.source, String(r.lineNo), r.code, safeText(nameOf(r)), r.direction === 'debit' ? minorToDecimal(r.amount.toString()) : '', r.direction === 'credit' ? minorToDecimal(r.amount.toString()) : '', r.currency]),
      ]);
    }
    if (entity === 'obligations') {
      const rows = await this.db.select().from(obligations).where(eq(obligations.spaceId, spaceId)).orderBy(asc(obligations.startsOn));
      return csv([
        ['payee', 'kind', 'amount', 'cadence', 'day_of_month', 'starts_on', 'ends_on', 'note'],
        ...rows.map((o) => [safeText(o.payee), o.kind, minorToDecimal(o.amountMinor.toString()), o.cadence, o.dayOfMonth === null ? '' : String(o.dayOfMonth), o.startsOn, o.endsOn ?? '', safeText(o.note ?? '')]),
      ]);
    }
    if (entity === 'assets') {
      const rows = await this.db.select().from(assets).where(eq(assets.spaceId, spaceId)).orderBy(asc(assets.acquiredOn));
      return csv([
        ['description', 'category', 'acquired_on', 'cost', 'disposed_on'],
        ...rows.map((a) => [safeText(a.description), a.category, a.acquiredOn, a.costMinor === null ? '' : minorToDecimal(a.costMinor.toString()), a.disposedOn ?? '']),
      ]);
    }
    if (entity === 'provider_facts') {
      // FR-235, AC-22.5: everything a provider supplied — whether or not the connection still exists — each
      // row labelled with where it came from, whose account, when it was fetched, and how the connection stands.
      const rows = await this.db
        .select({ f: connectionFacts, status: connections.status, revokedAt: connections.revokedAt })
        .from(connectionFacts)
        .innerJoin(connections, eq(connections.id, connectionFacts.connectionId))
        .where(eq(connectionFacts.spaceId, spaceId))
        .orderBy(asc(connectionFacts.fetchedAt), asc(connectionFacts.scope), asc(connectionFacts.providerRef));
      const now = this.clock.now();
      return csv([
        ['source', 'label', 'provider', 'connection_id', 'connection_status', 'connection_ended_at', 'holder', 'scope', 'account_ref', 'provider_ref', 'fetched_at', 'fresh_until', 'duplicate_of', 'data'],
        ...rows.map(({ f, status, revokedAt }) => [
          'provider',
          // FR-240, AC-23.3: the label as of this export — verified only inside the fact's window.
          freshnessOf(f, now).label,
          f.provider,
          f.connectionId,
          status,
          revokedAt?.toISOString() ?? '',
          f.holder,
          f.scope,
          safeText(f.accountRef),
          safeText(f.providerRef),
          f.fetchedAt.toISOString(),
          f.freshUntil.toISOString(),
          f.duplicateOf ?? '',
          safeText(JSON.stringify(f.payload)),
        ]),
      ]);
    }
    const rows = await this.db
      .select({ a: attachments, version: attachmentVersions.version, filename: documents.filename, sha256: documents.sha256, size: documents.sizeBytes })
      .from(attachments)
      .innerJoin(attachmentVersions, eq(attachmentVersions.attachmentId, attachments.id))
      .innerJoin(documents, eq(documents.id, attachmentVersions.documentId))
      .where(eq(attachments.spaceId, spaceId))
      .orderBy(asc(attachments.createdAt), asc(attachmentVersions.version));
    return csv([
      ['attachment_id', 'linked_to', 'linked_id', 'label', 'version', 'filename', 'size_bytes', 'sha256', 'expires_on'],
      ...rows.map((r) => [r.a.id, r.a.targetKind, (r.a.entryId ?? r.a.obligationId ?? r.a.assetId)!, safeText(r.a.label ?? ''), String(r.version), safeText(r.filename), String(r.size), r.sha256, r.a.expiresOn ?? '']),
    ]);
  }

  /**
   * The tables to export, read from the catalogue once: every table with a space_id, then — following
   * foreign keys — every table that hangs off one of those, however deep (a valuation's evidence).
   */
  schema(): Promise<TableInfo[]> {
    this.tables ??= (async () => {
      const cols = (await this.db.execute(sql`
        select c.relname as table_name, a.attname as column_name, a.attidentity <> '' as identity
          from pg_attribute a join pg_class c on c.oid = a.attrelid
         where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
         order by c.relname, a.attnum
      `)).rows as { table_name: string; column_name: string; identity: boolean }[];
      const fks = (await this.db.execute(sql`
        select child.relname as child, a.attname as col, parent.relname as parent
          from pg_constraint k
          join pg_class child on child.oid = k.conrelid
          join pg_class parent on parent.oid = k.confrelid
          join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
         where k.contype = 'f' and array_length(k.conkey, 1) = 1 and child.relnamespace = 'public'::regnamespace
         order by child.relname, a.attnum
      `)).rows as { child: string; col: string; parent: string }[];
      const columns = new Map<string, string[]>();
      const identity = new Map<string, string[]>();
      const references = new Map<string, Record<string, string>>();
      for (const c of cols) {
        columns.set(c.table_name, [...(columns.get(c.table_name) ?? []), c.column_name]);
        if (c.identity) identity.set(c.table_name, [...(identity.get(c.table_name) ?? []), c.column_name]);
      }
      for (const fk of fks) references.set(fk.child, { ...references.get(fk.child), [fk.col]: fk.parent });
      const info = (name: string, scope: string): TableInfo => ({ name, scope, columns: columns.get(name)!, references: references.get(name) ?? {}, identity: identity.get(name) ?? [] });
      const out = new Map<string, TableInfo>();
      for (const [name, list] of columns) {
        if (!NEVER.has(name) && !name.startsWith('__') && list.includes('space_id')) out.set(name, info(name, 'space_id = $space'));
      }
      let grew = true;
      while (grew) {
        grew = false;
        for (const fk of fks) {
          if (out.has(fk.child) || NEVER.has(fk.child) || fk.child.startsWith('__')) continue;
          const parent = out.get(fk.parent);
          if (!parent) continue;
          out.set(fk.child, info(fk.child, `"${fk.col}" in (select id from "${fk.parent}" where ${parent.scope})`));
          grew = true;
        }
      }
      return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
    })();
    return this.tables;
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}
