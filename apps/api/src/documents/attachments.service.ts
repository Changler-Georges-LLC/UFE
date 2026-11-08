import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import { Attachment, attachments, attachmentVersions, documents, journalEntries, User } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { checkUpload, storageUsage, storeDocument, type Upload } from './store';

export interface VersionView {
  version: number;
  documentId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: string;
  current: boolean;
}

export interface AttachmentView {
  id: string;
  entryId: string | null;
  label: string | null;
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
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    await this.entry(userId, spaceId, entryId, 'read');
    const rows = await this.db.select().from(attachments).where(and(eq(attachments.spaceId, spaceId), eq(attachments.entryId, entryId))).orderBy(asc(attachments.createdAt));
    return this.views(rows);
  }

  async attach(actor: User, spaceId: string, entryId: string, upload: Upload, label?: string): Promise<AttachmentView> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    await this.entry(actor.id, spaceId, entryId, 'attach');
    const file = checkUpload(upload, 'documento');
    const id = await this.db.transaction(async (tx) => {
      const now = this.clock.now();
      const documentId = await storeDocument(tx, spaceId, actor.id, now, file);
      // The same file attached again to the same entry is the attachment it already is.
      const [same] = await tx
        .select({ id: attachments.id })
        .from(attachments)
        .innerJoin(attachmentVersions, eq(attachmentVersions.attachmentId, attachments.id))
        .where(and(eq(attachments.entryId, entryId), eq(attachmentVersions.documentId, documentId)));
      if (same) return same.id;
      const [row] = await tx
        .insert(attachments)
        .values({ spaceId, targetKind: 'entry', entryId, label: label?.trim() || null, actorUserId: actor.id, createdAt: now })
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
      return { id: a.id, entryId: a.entryId, label: a.label, createdAt: a.createdAt.toISOString(), current: list[0]!, versions: list };
    });
  }

  private async entry(userId: string, spaceId: string, entryId: string, action: string): Promise<void> {
    const [row] = await this.db.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.id, entryId), eq(journalEntries.spaceId, spaceId)));
    if (!row) await this.privacy.entryNotFound(userId, spaceId, entryId, action);
  }

  private async find(spaceId: string, attachmentId: string): Promise<Attachment> {
    // Row-level security hides an attachment to an entry the reader cannot see.
    const [row] = await this.db.select().from(attachments).where(and(eq(attachments.id, attachmentId), eq(attachments.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'attachment_not_found', 'No attachment with this id in the space.');
    return row;
  }
}
