import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, lte, or, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import { assets, Attachment, attachments, AttachmentTarget, attachmentVersions, documents, journalEntries, obligations, User } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { checkUpload, storageUsage, storeDocument, type Upload } from './store';

const shiftDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface VersionView {
  version: number;
  documentId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: string;
  current: boolean;
}

/** US-064 / FR-125: what a document proves, named, so it can be found by it. */
export interface TargetRef {
  kind: AttachmentTarget;
  id: string;
}

export interface AttachmentView {
  id: string;
  entryId: string | null;
  target: TargetRef & { label: string; date: string | null };
  label: string | null;
  /** FR-126: when the document stops being valid; null when it does not expire. */
  expiresOn: string | null;
  createdAt: string;
  current: VersionView;
  /** AC-11.4: every version, newest first; the originals stay retrievable. */
  versions: VersionView[];
}

/**
 * US-062 / FR-124, FR-125, FR-130, AC-11.4, AC-11.5: evidence attached to the entry it proves. A
 * replacement is a new version, marked current; the earlier ones stay, byte for byte. Every upload
 * is weighed against the space's storage before it is stored.
 */
@Injectable()
export class AttachmentsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
  ) {}

  async forEntry(userId: string, spaceId: string, entryId: string): Promise<AttachmentView[]> {
    return this.forTarget(userId, spaceId, { kind: 'entry', id: entryId });
  }

  /** FR-125: a document is found by what it is linked to. */
  async forTarget(userId: string, spaceId: string, target: TargetRef): Promise<AttachmentView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    await this.requireTarget(userId, spaceId, target, 'read');
    const rows = await this.db.select().from(attachments).where(and(eq(attachments.spaceId, spaceId), this.linkedTo(target))).orderBy(asc(attachments.createdAt));
    return this.views(rows);
  }

  async attach(actor: User, spaceId: string, entryId: string, upload: Upload, label?: string, expiresOn?: string): Promise<AttachmentView> {
    return this.attachTo(actor, spaceId, { kind: 'entry', id: entryId }, upload, label, expiresOn);
  }

  async attachTo(actor: User, spaceId: string, target: TargetRef, upload: Upload, label?: string, expiresOn?: string): Promise<AttachmentView> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    await this.requireTarget(actor.id, spaceId, target, 'attach');
    const file = checkUpload(upload, 'documento');
    const id = await this.db.transaction(async (tx) => {
      const now = this.clock.now();
      const documentId = await storeDocument(tx, spaceId, actor.id, now, file);
      // The same file attached again to the same entry is the attachment it already is.
      const [same] = await tx
        .select({ id: attachments.id })
        .from(attachments)
        .innerJoin(attachmentVersions, eq(attachmentVersions.attachmentId, attachments.id))
        .where(and(eq(attachments.spaceId, spaceId), this.linkedTo(target), eq(attachmentVersions.documentId, documentId)));
      if (same) return same.id;
      const [row] = await tx
        .insert(attachments)
        .values({
          spaceId,
          targetKind: target.kind,
          entryId: target.kind === 'entry' ? target.id : null,
          obligationId: target.kind === 'obligation' ? target.id : null,
          assetId: target.kind === 'asset' ? target.id : null,
          label: label?.trim() || null,
          expiresOn: expiresOn ?? null,
          actorUserId: actor.id,
          createdAt: now,
        })
        .returning({ id: attachments.id });
      await tx.insert(attachmentVersions).values({ attachmentId: row!.id, version: 1, documentId, actorUserId: actor.id, createdAt: now });
      return row!.id;
    });
    return (await this.views(await this.db.select().from(attachments).where(eq(attachments.id, id))))[0]!;
  }

  /** AC-11.4: a replacement becomes the current version; the one it replaces stays, retrievable. */
  async replace(actor: User, spaceId: string, attachmentId: string, upload: Upload): Promise<AttachmentView> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const attachment = await this.find(spaceId, attachmentId);
    const file = checkUpload(upload, 'documento');
    await this.db.transaction(async (tx) => {
      const now = this.clock.now();
      const [latest] = await tx
        .select()
        .from(attachmentVersions)
        .where(eq(attachmentVersions.attachmentId, attachment.id))
        .orderBy(desc(attachmentVersions.version))
        .limit(1)
        .for('update');
      const documentId = await storeDocument(tx, spaceId, actor.id, now, file);
      if (latest && latest.documentId === documentId) {
        throw new AppError(HttpStatus.CONFLICT, 'same_document', 'That is already the current version.');
      }
      await tx.insert(attachmentVersions).values({ attachmentId: attachment.id, version: (latest?.version ?? 0) + 1, documentId, actorUserId: actor.id, createdAt: now });
    });
    return (await this.views([attachment]))[0]!;
  }

  /** One version's file — the current one or any earlier — for whoever can see the entry. */
  async file(userId: string, spaceId: string, attachmentId: string, version: number) {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const attachment = await this.find(spaceId, attachmentId);
    const [row] = await this.db
      .select({ doc: documents })
      .from(attachmentVersions)
      .innerJoin(documents, eq(documents.id, attachmentVersions.documentId))
      .where(and(eq(attachmentVersions.attachmentId, attachment.id), eq(attachmentVersions.version, version)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'version_not_found', 'No such version of this attachment.');
    return row.doc;
  }

  /** What a document is called and when it expires can change; its versions cannot. */
  async edit(actor: User, spaceId: string, attachmentId: string, input: { label?: string | null; expiresOn?: string | null }): Promise<AttachmentView> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const attachment = await this.find(spaceId, attachmentId);
    const [row] = await this.db
      .update(attachments)
      .set({
        ...(input.label !== undefined ? { label: input.label?.trim() || null } : {}),
        ...(input.expiresOn !== undefined ? { expiresOn: input.expiresOn } : {}),
      })
      .where(eq(attachments.id, attachment.id))
      .returning();
    return (await this.views([row!]))[0]!;
  }

  /**
   * US-064: the space's documents, found by what they prove — a kind of link, and words matched
   * against the document's name, its label and what it is attached to. Only what the reader may see.
   */
  async search(userId: string, spaceId: string, input: { kind?: AttachmentTarget; q?: string }): Promise<AttachmentView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const q = input.q?.trim();
    const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const rows = await this.db
      .selectDistinct({ a: attachments, created: attachments.createdAt })
      .from(attachments)
      .innerJoin(attachmentVersions, eq(attachmentVersions.attachmentId, attachments.id))
      .innerJoin(documents, eq(documents.id, attachmentVersions.documentId))
      .leftJoin(journalEntries, eq(journalEntries.id, attachments.entryId))
      .leftJoin(obligations, eq(obligations.id, attachments.obligationId))
      .leftJoin(assets, eq(assets.id, attachments.assetId))
      .where(
        and(
          eq(attachments.spaceId, spaceId),
          ...(input.kind ? [eq(attachments.targetKind, input.kind)] : []),
          ...(like
            ? [
                or(
                  ilike(attachments.label, like),
                  ilike(documents.filename, like),
                  ilike(journalEntries.description, like),
                  ilike(obligations.payee, like),
                  ilike(assets.description, like),
                ),
              ]
            : []),
        ),
      )
      .orderBy(desc(attachments.createdAt))
      .limit(200);
    return this.views(rows.map((r) => r.a));
  }

  /** FR-126: documents that expire within `days`, and those that expired in the last week. */
  async expiring(userId: string, spaceId: string, days = 60): Promise<AttachmentView[]> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const rows = await this.expiringBetween(spaceId, shiftDays(today, -7), shiftDays(today, days));
    return this.views(rows);
  }

  /** FR-126, for the daily reminders: run as the reader, so a private entry's document never shows. */
  async expiringViews(spaceId: string, from: string, to: string): Promise<AttachmentView[]> {
    return this.views(await this.expiringBetween(spaceId, from, to));
  }

  /** Shared with the daily reminders: read as the reader, so a private entry's document never shows. */
  async expiringBetween(spaceId: string, from: string, to: string): Promise<Attachment[]> {
    return this.db
      .select()
      .from(attachments)
      .where(and(eq(attachments.spaceId, spaceId), isNotNull(attachments.expiresOn), gte(attachments.expiresOn, from), lte(attachments.expiresOn, to)))
      .orderBy(asc(attachments.expiresOn));
  }

  /** FR-130: stated before upload. */
  async usage(userId: string, spaceId: string) {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return storageUsage(this.db, spaceId);
  }

  /** How many attachments each of these entries has — so a list can show the paperclip. */
  async counts(spaceId: string, entryIds: string[]): Promise<Map<string, number>> {
    if (entryIds.length === 0) return new Map();
    const rows = await this.db
      .select({ entryId: attachments.entryId, n: sql<number>`count(*)::int` })
      .from(attachments)
      .where(and(eq(attachments.spaceId, spaceId), inArray(attachments.entryId, entryIds)))
      .groupBy(attachments.entryId);
    return new Map(rows.map((r) => [r.entryId!, r.n]));
  }

  private async views(rows: Attachment[]): Promise<AttachmentView[]> {
    if (rows.length === 0) return [];
    const ids = (kind: AttachmentTarget, pick: (a: Attachment) => string | null) => [...new Set(rows.filter((r) => r.targetKind === kind).map(pick).filter((x): x is string => !!x))];
    const entryIds = ids('entry', (a) => a.entryId);
    const obligationIds = ids('obligation', (a) => a.obligationId);
    const assetIds = ids('asset', (a) => a.assetId);
    const named = new Map<string, { label: string; date: string | null }>();
    if (entryIds.length) for (const e of await this.db.select({ id: journalEntries.id, d: journalEntries.description, on: journalEntries.entryDate }).from(journalEntries).where(inArray(journalEntries.id, entryIds))) named.set(e.id, { label: e.d, date: e.on });
    if (obligationIds.length) for (const o of await this.db.select({ id: obligations.id, d: obligations.payee, on: obligations.startsOn }).from(obligations).where(inArray(obligations.id, obligationIds))) named.set(o.id, { label: o.d, date: o.on });
    if (assetIds.length) for (const x of await this.db.select({ id: assets.id, d: assets.description, on: assets.acquiredOn }).from(assets).where(inArray(assets.id, assetIds))) named.set(x.id, { label: x.d, date: x.on });
    const targetOf = (a: Attachment) => {
      const id = (a.entryId ?? a.obligationId ?? a.assetId)!;
      return { kind: a.targetKind, id, ...(named.get(id) ?? { label: '', date: null }) };
    };
    const versions = await this.db
      .select({ v: attachmentVersions, filename: documents.filename, contentType: documents.contentType, sizeBytes: documents.sizeBytes })
      .from(attachmentVersions)
      .innerJoin(documents, eq(documents.id, attachmentVersions.documentId))
      .where(inArray(attachmentVersions.attachmentId, rows.map((r) => r.id)))
      .orderBy(desc(attachmentVersions.version));
    return rows.map((a) => {
      const own = versions.filter((x) => x.v.attachmentId === a.id);
      const list: VersionView[] = own.map((x, i) => ({
        version: x.v.version,
        documentId: x.v.documentId,
        filename: x.filename,
        contentType: x.contentType,
        sizeBytes: x.sizeBytes,
        uploadedAt: x.v.createdAt.toISOString(),
        current: i === 0,
      }));
      return {
        id: a.id,
        entryId: a.entryId,
        target: targetOf(a),
        label: a.label,
        expiresOn: a.expiresOn,
        createdAt: a.createdAt.toISOString(),
        current: list[0]!,
        versions: list,
      };
    });
  }

  /** The thing a document is linked to must be in the space — and, for an entry, visible to the reader. */
  private async requireTarget(userId: string, spaceId: string, target: TargetRef, action: string): Promise<void> {
    if (target.kind === 'entry') {
      const [row] = await this.db.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.id, target.id), eq(journalEntries.spaceId, spaceId)));
      if (!row) await this.privacy.entryNotFound(userId, spaceId, target.id, action);
      return;
    }
    const table = target.kind === 'obligation' ? obligations : assets;
    const [row] = await this.db.select({ id: table.id }).from(table).where(and(eq(table.id, target.id), eq(table.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, `${target.kind}_not_found`, `No ${target.kind} with this id in the space.`);
  }

  private linkedTo(target: TargetRef) {
    return target.kind === 'entry' ? eq(attachments.entryId, target.id) : target.kind === 'obligation' ? eq(attachments.obligationId, target.id) : eq(attachments.assetId, target.id);
  }

  private async find(spaceId: string, attachmentId: string): Promise<Attachment> {
    // Row-level security hides an attachment to an entry the reader cannot see.
    const [row] = await this.db.select().from(attachments).where(and(eq(attachments.id, attachmentId), eq(attachments.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'attachment_not_found', 'No attachment with this id in the space.');
    return row;
  }
}
