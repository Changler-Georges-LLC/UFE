import { HttpStatus } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { AppError } from '../common/errors';
import type { Database } from '../db/database';
import { documents } from '../db/schema';
import { type DocumentType, MAX_DOCUMENT_BYTES, SPACE_STORAGE_BYTES, sniffType } from './document-types';

export interface Upload {
  body: unknown;
  contentType: string | undefined;
  filename: string | undefined;
}

export interface CheckedUpload {
  bytes: Buffer;
  type: DocumentType;
  sha256: string;
  filename: string;
}

const EXTENSION: Record<DocumentType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'application/pdf': 'pdf',
};

/**
 * Checks an uploaded file before anything is written: the bytes decide the type, not the client's
 * word, and it must be small. `fallbackName` names it when the device sent no usable name.
 */
export function checkUpload(upload: Upload, fallbackName: string): CheckedUpload {
  if (!Buffer.isBuffer(upload.body) || upload.body.length === 0) {
    throw new AppError(HttpStatus.BAD_REQUEST, 'document_empty', 'Send the file itself as the request body.');
  }
  const bytes = upload.body;
  if (bytes.length > MAX_DOCUMENT_BYTES) {
    throw new AppError(HttpStatus.PAYLOAD_TOO_LARGE, 'too_large', 'A document can be up to 5 MB.');
  }
  const type = sniffType(bytes);
  const claimed = upload.contentType?.split(';')[0]?.trim();
  if (!type || type !== claimed) {
    throw new AppError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'unsupported_type', 'A document is a photo (JPEG, PNG, WebP, HEIC) or a PDF.');
  }
  return { bytes, type, sha256: createHash('sha256').update(bytes).digest('hex'), filename: cleanFilename(upload.filename, `${fallbackName}.${EXTENSION[type]}`) };
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** FR-130: what a space keeps in documents, and how much it may. */
export async function storageUsage(db: Pick<Database, 'select'>, spaceId: string): Promise<{ usedBytes: number; limitBytes: number; maxFileBytes: number }> {
  const [row] = await db
    .select({ used: sql<string>`coalesce(sum(${documents.sizeBytes}), 0)::text` })
    .from(documents)
    .where(eq(documents.spaceId, spaceId));
  // An operator can set a different allowance; 200 MB unless told otherwise.
  const limitBytes = Number(process.env.UFE_SPACE_STORAGE_BYTES) || SPACE_STORAGE_BYTES;
  return { usedBytes: Number(row?.used ?? 0), limitBytes, maxFileBytes: MAX_DOCUMENT_BYTES };
}

/** Stores the file once per space (FR-124: the same bytes are one document) and returns its id. */
export async function storeDocument(tx: Tx, spaceId: string, actorUserId: string, now: Date, file: CheckedUpload): Promise<string> {
  const [known] = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.spaceId, spaceId), eq(documents.sha256, file.sha256)));
  if (known) return known.id;
  // FR-130: a new file that would not fit is refused, saying how much room is left — never silently.
  const usage = await storageUsage(tx, spaceId);
  if (usage.usedBytes + file.bytes.length > usage.limitBytes) {
    throw new AppError(HttpStatus.PAYLOAD_TOO_LARGE, 'storage_full', 'This space has no room left for that file.', {
      usedBytes: usage.usedBytes,
      limitBytes: usage.limitBytes,
      fileBytes: file.bytes.length,
    });
  }
  const [inserted] = await tx
    .insert(documents)
    .values({ spaceId, sha256: file.sha256, contentType: file.type, sizeBytes: file.bytes.length, filename: file.filename, content: file.bytes, actorUserId, createdAt: now })
    .onConflictDoNothing()
    .returning({ id: documents.id });
  if (inserted) return inserted.id;
  const [existing] = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.spaceId, spaceId), eq(documents.sha256, file.sha256)));
  return existing!.id;
}

/** A display name only: path parts and control characters gone, length capped, a fallback if empty. */
function cleanFilename(raw: string | undefined, fallback: string): string {
  let name = '';
  try {
    name = decodeURIComponent(raw ?? '');
  } catch {
    name = raw ?? '';
  }
  name = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, 120);
  return name || fallback;
}
