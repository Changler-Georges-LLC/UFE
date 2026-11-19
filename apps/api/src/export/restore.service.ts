import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { unzip, ZipFile, ZipFormatError } from '../documents/zip';
import { SpacesService } from '../spaces/spaces.service';
import { ExportService, TableInfo } from './export.service';
import { startTrial } from '../commercial/entitlements.service';

/** What an upload may be, packed and unpacked: a full space of documents (FR-130) with room to spare. */
export const MAX_RESTORE_BYTES = 300 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 600 * 1024 * 1024;
const CHUNK = 500;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/**
 * Who belongs and who was asked: the person restoring becomes the only member, so these start anew.
 * The audit trail too: the restore writes its own (US-067), naming who restored and when.
 */
const SKIP = new Set(['memberships', 'invitations', 'access_audit', 'audit_events', 'space_plans', 'checkout_offers', 'subscriptions', 'charges', 'connections', 'connection_events', 'connection_credentials', 'connection_facts', 'connection_account_reads', 'provider_account_links', 'figure_conflict_decisions']);
/** Closing a month locks it, so closes go in after every entry they cover. */
const LAST = ['period_closes'];
/** Text kept byte for byte: a close's snapshot is checked against its hash (FR-112), so its old ids stay. */
const VERBATIM: Record<string, string[]> = { period_closes: ['statements'] };
/** What a personal space holds before anything is recorded in it. */
const FRESH_ALLOWED = new Set(['accounts', 'memberships', 'onboarding_progress', 'due_reminders', 'audit_events', 'space_plans', 'checkout_offers', 'subscriptions', 'charges', 'connections', 'connection_events', 'connection_credentials', 'connection_facts', 'connection_account_reads', 'provider_account_links', 'figure_conflict_decisions']);

interface Manifest {
  format: string;
  exportedAt: string;
  space: { id: string; kind: 'personal' | 'household' | 'business'; name: string | null; functionalCurrency: string; timezone: string; fiscalYearStartMonth: number };
  tables: { name: string; rows: number; file: string }[];
  balances: { accountId: string; code: string; balanceMinor: string }[];
  documents: { id: string; path: string; sha256: string }[];
  files: { path: string; sizeBytes: number; sha256: string }[];
}

interface Archived {
  prefix: string;
  manifest: Manifest;
  /** Each table's rows exactly as exported, one JSON object per line. */
  rows: Map<string, string[]>;
  documents: Map<string, Buffer>;
}

export interface RestoredSpace {
  id: string;
  kind: Manifest['space']['kind'];
  name: string | null;
  from: { spaceId: string; exportedAt: string };
  tables: { name: string; rows: number }[];
  entries: number;
  balancesChecked: number;
  documentsChecked: number;
}

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const refuse = (code: string, message: string, details?: Record<string, unknown>) => new AppError(HttpStatus.UNPROCESSABLE_ENTITY, code, message, details);

/**
 * US-066 / FR-132, AC-12.1: an export read back into a fresh space, exactly. Every file is checked
 * against the manifest first; every row goes in as exported, with new ids (the original space may
 * still exist) and the person restoring in place of whoever acted; then every account balance and
 * every document checksum is compared with what the manifest recorded. Anything short of an exact
 * match and nothing is kept.
 */
@Injectable()
export class RestoreService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly exports: ExportService,
  ) {}

  async restore(userId: string, archive: Buffer): Promise<{ spaces: RestoredSpace[] }> {
    const schema = new Map((await this.exports.schema()).map((t) => [t.name, t]));
    const archived = this.read(archive, schema);
    const personal = archived.filter((a) => a.manifest.space.kind === 'personal');
    if (personal.length > 1) throw refuse('restore_two_personal', 'An archive can hold one personal space to restore.');
    const personalId = personal.length ? await this.freshPersonalSpace(userId, schema) : null;
    const now = this.clock.now();

    try {
      return await this.db.transaction(async (tx) => {
        const restored: RestoredSpace[] = [];
        for (const a of archived) restored.push(await this.restoreOne(tx, userId, a, schema, a.manifest.space.kind === 'personal' ? personalId! : null, now));
        // Every deferred check — entries balance, controls agree — answers now, before anything is compared.
        await tx.execute(sql`set constraints all immediate`);
        for (const [i, a] of archived.entries()) await this.verify(tx, a, restored[i]!, schema);
        return { spaces: restored };
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      const code = (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
      throw refuse('restore_refused', 'The archive could not be restored as it is; nothing was kept.', code ? { dbCode: code } : undefined);
    }
  }

  /** Unpacks the archive and checks every file against the manifest that names it. */
  private read(archive: Buffer, schema: Map<string, TableInfo>): Archived[] {
    let files: ZipFile[];
    try {
      files = unzip(archive, MAX_UNPACKED_BYTES);
    } catch (err) {
      if (err instanceof ZipFormatError) throw refuse(err.code, err.code === 'archive_too_large' ? 'The archive unpacks to more than a restore can take.' : 'This file is not a ZIP archive that can be read.');
      throw err;
    }
    const byPath = new Map(files.map((f) => [f.path, f.data]));
    // One space at the top, or one folder per space (the "everything" export).
    const prefixes = files.map((f) => /^([^/]+\/)?manifest\.json$/.exec(f.path)).filter((m) => m !== null).map((m) => m[1] ?? '');
    if (prefixes.length === 0) throw refuse('archive_not_ufe', 'This archive is not a UFE export: it has no manifest.json.');

    return prefixes.map((prefix) => {
      let manifest: Manifest;
      try {
        manifest = JSON.parse(byPath.get(`${prefix}manifest.json`)!.toString('utf8')) as Manifest;
      } catch {
        throw refuse('archive_not_ufe', 'The manifest cannot be read.', { path: `${prefix}manifest.json` });
      }
      if (manifest.format !== 'ufe-export-1') throw refuse('archive_format_unknown', 'This export was written in a format this version cannot read.', { format: manifest.format });
      for (const f of manifest.files) {
        const data = byPath.get(`${prefix}${f.path}`);
        if (!data || data.length !== f.sizeBytes || sha(data) !== f.sha256) throw refuse('archive_damaged', 'A file in the archive does not match its checksum.', { path: `${prefix}${f.path}` });
      }
      const rows = new Map<string, string[]>();
      for (const t of manifest.tables) {
        const info = schema.get(t.name);
        if (!info) throw refuse('archive_newer', 'This export holds data this version does not know.', { table: t.name });
        const data = byPath.get(`${prefix}${t.file}`);
        if (!data || !manifest.files.some((f) => f.path === t.file)) throw refuse('archive_damaged', 'A table named in the manifest is missing.', { table: t.name });
        const lines = data.toString('utf8').split('\n').filter((l) => l !== '');
        if (lines.length !== t.rows) throw refuse('archive_damaged', 'A table does not hold the rows the manifest counts.', { table: t.name });
        const unknown = Object.keys(JSON.parse(lines[0]!) as object).filter((c) => !info.columns.includes(c));
        if (unknown.length) throw refuse('archive_newer', 'This export holds data this version does not know.', { table: t.name, columns: unknown });
        rows.set(t.name, lines);
      }
      const documents = new Map<string, Buffer>();
      for (const d of manifest.documents) {
        const data = byPath.get(`${prefix}${d.path}`);
        if (!data || sha(data) !== d.sha256) throw refuse('archive_damaged', 'A document does not match its checksum.', { path: `${prefix}${d.path}` });
        documents.set(d.id, data);
      }
      // Members cannot be restored without the people themselves; one person's books can.
      const people = new Set<string>();
      for (const [name, lines] of rows) {
        const userCols = Object.entries(schema.get(name)!.references).filter(([, parent]) => parent === 'users').map(([col]) => col);
        if (userCols.length === 0) continue;
        for (const line of lines) {
          const row = JSON.parse(line) as Record<string, unknown>;
          for (const c of userCols) if (typeof row[c] === 'string') people.add(row[c]);
        }
      }
      if (people.size > 1) throw refuse('restore_one_person', 'A space with more than one member cannot be restored yet: only one person’s books can be.', { members: people.size });
      return { prefix, manifest, rows, documents };
    });
  }

  /**
   * A personal space exists from registration (FR-004) and there is one per person, so a personal
   * export goes back into it — but only while nothing has been recorded there.
   */
  private async freshPersonalSpace(userId: string, schema: Map<string, TableInfo>): Promise<string> {
    const id = await this.spaces.personalSpaceId(userId);
    if (!id) throw refuse('restore_refused', 'There is no personal space to restore into.');
    for (const t of schema.values()) {
      if (t.scope !== 'space_id = $space' || FRESH_ALLOWED.has(t.name)) continue;
      const result = await this.db.execute(sql.raw(`select 1 from "${t.name}" where space_id = '${id}' limit 1`));
      if (result.rows.length) throw new AppError(HttpStatus.CONFLICT, 'personal_space_not_empty', 'Your personal space already holds records, so a personal export cannot be restored into it.', { table: t.name });
    }
    const own = await this.db.execute(sql`select 1 from accounts where space_id = ${id} and template_key is null limit 1`);
    if (own.rows.length) throw new AppError(HttpStatus.CONFLICT, 'personal_space_not_empty', 'Your personal space already holds records, so a personal export cannot be restored into it.', { table: 'accounts' });
    return id;
  }

  private async restoreOne(tx: Database, userId: string, a: Archived, schema: Map<string, TableInfo>, personalId: string | null, now: Date): Promise<RestoredSpace> {
    const s = a.manifest.space;
    let spaceId: string;
    if (personalId) {
      spaceId = personalId;
      // The chart the space was given at registration makes way for the one in the archive.
      await tx.execute(sql`delete from onboarding_progress where space_id = ${spaceId}`);
      await tx.execute(sql`delete from due_reminders where space_id = ${spaceId}`);
      await tx.execute(sql`delete from accounts where space_id = ${spaceId}`);
      await tx.execute(sql`update spaces set functional_currency = ${s.functionalCurrency}, timezone = ${s.timezone}, fiscal_year_start_month = ${s.fiscalYearStartMonth} where id = ${spaceId}`);
    } else {
      const created = await tx.execute(sql`
        insert into spaces (kind, name, owner_user_id, functional_currency, timezone, fiscal_year_start_month, created_at)
        values (${s.kind}, ${s.name}, ${userId}, ${s.functionalCurrency}, ${s.timezone}, ${s.fiscalYearStartMonth}, ${now})
        returning id
      `);
      spaceId = (created.rows[0] as { id: string }).id;
      await tx.execute(sql`insert into memberships (space_id, user_id, role, created_at) values (${spaceId}, ${userId}, 'owner', ${now})`);
      // E14: a restored space is a new space, with the same trial any new space gets; its plan is not copied.
      await startTrial(tx, spaceId, s.kind, now);
    }

    // Every id in the archive gets a new one; the space is the new space; whoever acted is now you.
    const ids = new Map<string, string>([[s.id, spaceId]]);
    for (const [name, lines] of a.rows) {
      const info = schema.get(name)!;
      const userCols = Object.entries(info.references).filter(([, parent]) => parent === 'users').map(([col]) => col);
      for (const line of lines) {
        const row = JSON.parse(line) as Record<string, unknown>;
        if (info.columns.includes('id') && typeof row.id === 'string') ids.set(row.id, randomUUID());
        for (const c of userCols) if (typeof row[c] === 'string') ids.set(row[c], userId);
      }
    }
    const remap = (text: string) => text.replace(UUID, (id) => ids.get(id) ?? id);

    const restored: { name: string; rows: number }[] = [];
    for (const name of this.order([...a.rows.keys()].filter((n) => !SKIP.has(n)), schema)) {
      const info = schema.get(name)!;
      let lines = a.rows.get(name)!.map((line) => this.remapRow(name, line, remap));
      lines = this.parentsFirst(info, lines);
      if (name === 'obligation_instances') lines = lines.map(unverified);
      if (name === 'statement_lines') lines = lines.map(unfed);
      if (info.identity.length) {
        // Postgres numbers these itself; the order they were numbered in is kept.
        const col = info.identity[0]!;
        lines = lines.map((l) => ({ l, n: Number((JSON.parse(l) as Record<string, unknown>)[col]) })).sort((x, y) => x.n - y.n).map((x) => x.l);
      }
      if (name === 'documents') {
        const back = new Map([...a.documents.keys()].map((old) => [ids.get(old), old]));
        lines = lines.map((line) => {
          const oldId = back.get((JSON.parse(line) as { id: string }).id);
          const content = oldId ? a.documents.get(oldId) : undefined;
          if (!content) throw refuse('archive_damaged', 'A document named in the data is missing from the archive.');
          return `{"content": "\\\\x${content.toString('hex')}", ${line.slice(1)}`;
        });
      }
      const columns = Object.keys(JSON.parse(lines[0]!) as object).filter((c) => info.columns.includes(c) && !info.identity.includes(c));
      const list = columns.map((c) => `"${c}"`).join(', ');
      const size = name === 'documents' ? 1 : CHUNK;
      for (let i = 0; i < lines.length; i += size) {
        const batch = `[${lines.slice(i, i + size).join(',')}]`;
        await tx.execute(sql`insert into ${sql.identifier(name)} (${sql.raw(list)}) select ${sql.raw(list)} from jsonb_populate_recordset(null::${sql.identifier(name)}, ${batch}::jsonb)`);
      }
      restored.push({ name, rows: lines.length });
    }
    const entries = restored.find((r) => r.name === 'journal_entries')?.rows ?? 0;
    return {
      id: spaceId,
      kind: s.kind,
      name: s.name,
      from: { spaceId: s.id, exportedAt: a.manifest.exportedAt },
      tables: restored.sort((x, y) => x.name.localeCompare(y.name)),
      entries,
      balancesChecked: 0,
      documentsChecked: 0,
    };
  }

  /** New ids everywhere in the row, except in text that must stay byte for byte. */
  private remapRow(table: string, line: string, remap: (text: string) => string): string {
    const verbatim = VERBATIM[table];
    if (!verbatim) return remap(line);
    // These tables hold no number too big for JSON.parse, so the row can be taken apart safely.
    const row = JSON.parse(line) as Record<string, unknown>;
    const kept = Object.fromEntries(verbatim.map((c) => [c, row[c]]));
    for (const c of verbatim) row[c] = null;
    const out = JSON.parse(remap(JSON.stringify(row))) as Record<string, unknown>;
    return JSON.stringify({ ...out, ...kept });
  }

  /** Tables in an order where every row's parent is already in: parents, then children; closes last. */
  private order(names: string[], schema: Map<string, TableInfo>): string[] {
    const present = new Set(names);
    const done: string[] = [];
    const pending = names.filter((n) => !LAST.includes(n)).sort();
    while (pending.length) {
      const i = pending.findIndex((n) => Object.values(schema.get(n)!.references).every((p) => p === n || !present.has(p) || done.includes(p) || LAST.includes(p)));
      // A cycle between tables would land here; none exists, but the order must still finish.
      const [next] = pending.splice(i < 0 ? 0 : i, 1);
      done.push(next!);
    }
    return [...done, ...LAST.filter((n) => present.has(n))];
  }

  /** Within one table (an account under its group, a reversal after its entry), parents first. */
  private parentsFirst(info: TableInfo, lines: string[]): string[] {
    const self = Object.entries(info.references).filter(([, p]) => p === info.name).map(([c]) => c);
    if (self.length === 0) return lines;
    const rows = lines.map((l) => ({ l, row: JSON.parse(l) as Record<string, unknown> }));
    const ids = new Set(rows.map((r) => r.row.id as string));
    const placed = new Set<string>();
    const out: string[] = [];
    let left = rows;
    while (left.length) {
      const ready = left.filter((r) => self.every((c) => r.row[c] == null || !ids.has(r.row[c] as string) || placed.has(r.row[c] as string)));
      const take = ready.length ? ready : left; // a self-cycle: let the database decide
      for (const r of take) {
        out.push(r.l);
        placed.add(r.row.id as string);
      }
      left = left.filter((r) => !take.includes(r));
    }
    return out;
  }

  /** AC-12.1: every count, every account balance and every document checksum, against the manifest. */
  private async verify(tx: Database, a: Archived, restored: RestoredSpace, schema: Map<string, TableInfo>): Promise<void> {
    const spaceId = restored.id;
    for (const t of a.manifest.tables) {
      if (SKIP.has(t.name)) continue;
      const scope = schema.get(t.name)!.scope.replaceAll('$space', `'${spaceId}'`);
      const result = await tx.execute(sql.raw(`select count(*)::int as n from "${t.name}" where ${scope}`));
      const n = (result.rows[0] as { n: number }).n;
      if (n !== t.rows) throw refuse('restore_mismatch', 'A table did not come back with every row.', { table: t.name, expected: t.rows, restored: n });
    }

    const balances = await tx.execute(sql`
      select a.code, coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end), 0)::text as balance
        from accounts a left join journal_lines l on l.account_id = a.id
       where a.space_id = ${spaceId} group by a.id, a.code
    `);
    const now = new Map((balances.rows as { code: string; balance: string }[]).map((b) => [b.code, b.balance]));
    if (now.size !== a.manifest.balances.length) throw refuse('restore_mismatch', 'The accounts did not all come back.', { expected: a.manifest.balances.length, restored: now.size });
    for (const b of a.manifest.balances) {
      if (now.get(b.code) !== b.balanceMinor) throw refuse('restore_mismatch', 'An account balance does not reconcile with the export.', { code: b.code, expected: b.balanceMinor, restored: now.get(b.code) ?? null });
    }

    const docs = await tx.execute(sql`select sha256, encode(sha256(content), 'hex') as actual from documents where space_id = ${spaceId}`);
    const stored = docs.rows as { sha256: string; actual: string }[];
    const expected = a.manifest.documents.map((d) => d.sha256).sort();
    if (stored.length !== expected.length || stored.some((d) => d.sha256 !== d.actual) || stored.map((d) => d.sha256).sort().join() !== expected.join()) {
      throw refuse('restore_mismatch', 'The documents do not match their checksums.');
    }
    restored.balancesChecked = a.manifest.balances.length;
    restored.documentsChecked = stored.length;
  }
}

/**
 * US-116: provider facts never travel into a restored space, so a bill a provider's confirmation paid
 * cannot point at it there. It comes back as what can still be shown: posted through UFE if it was, else
 * reported paid. Its date and purchase are kept. Done on the text, since a row may hold bigints.
 */
function unverified(line: string): string {
  if (!/"provenance":\s*"provider_verified"/.test(line)) return line;
  const posted = !/"spend_id":\s*null/.test(line) || !/"repayment_id":\s*null/.test(line);
  return line.replace(/"provenance":\s*"provider_verified"/, `"provenance": "${posted ? 'ledger' : 'user_reported'}"`).replace(/"confirmation_fact_id":\s*"[0-9a-f-]+"/, '"confirmation_fact_id": null');
}

/**
 * E24: a statement line a bank connection brought keeps its movement in a restored space, but not the link
 * to the provider fact — those never travel. Done on the text, since a row holds bigints.
 */
function unfed(line: string): string {
  return line.replace(/"fact_id":\s*"[0-9a-f-]+"/, '"fact_id": null').replace(/"provider_part":\s*"[a-z]+"/, '"provider_part": null');
}
