import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, attachments, attachmentVersions, documents, journalEntries, journalLines } from '../db/schema';
import { minorToDecimal, safeText } from '../ledger/csv';
import { SpacesService } from '../spaces/spaces.service';
import { zip } from './zip';

/** The longest period one package covers; a longer review is two packages. */
export const MAX_PACKAGE_DAYS = 366;

/** The words the package is written in — supplied by the reader's language; Spanish when absent. */
export interface EvidenceLabels {
  title: string;
  period: string;
  generated: string;
  entries: string;
  documents: string;
  date: string;
  description: string;
  account: string;
  debit: string;
  credit: string;
  noDocuments: string;
  version: string;
  verify: string;
}

export const DEFAULT_LABELS: EvidenceLabels = {
  title: 'Paquete de evidencia',
  period: 'Período',
  generated: 'Generado',
  entries: 'Asientos',
  documents: 'Documentos',
  date: 'Fecha',
  description: 'Descripción',
  account: 'Cuenta',
  debit: 'Débito',
  credit: 'Crédito',
  noDocuments: 'Sin documentos',
  version: 'versión',
  verify: 'manifest.json lista cada archivo de este paquete con su huella SHA-256: cualquier cambio en un archivo cambiaría su huella.',
};

export interface EvidenceInput {
  from: string;
  to: string;
  /** Template accounts named in the reader's language: { bank: 'Banco', … }. */
  names?: Record<string, string>;
  labels?: Partial<EvidenceLabels>;
}

export interface EvidenceSummary {
  from: string;
  to: string;
  entries: number;
  documents: number;
  documentBytes: number;
}

interface Gathered {
  space: { id: string; name: string | null; functionalCurrency: string };
  entries: (typeof journalEntries.$inferSelect)[];
  lines: { entryId: string; lineNo: number; accountId: string; direction: 'debit' | 'credit'; amountMinor: bigint; code: string; name: string | null; templateKey: string | null }[];
  versions: { entryId: string; attachmentId: string; label: string | null; version: number; documentId: string; filename: string; contentType: string; sizeBytes: number; sha256: string; content: Buffer }[];
}

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const cell = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
/** A file name that every operating system accepts: no path parts, no reserved characters. */
const safeName = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80) || 'documento';

/**
 * US-063 / FR-127: an evidence package for a date range — the entries, every version of their
 * documents, and a manifest that names each file with its SHA-256 — so an accountant can review
 * without the product and without screenshots. It holds only what the person asking may see.
 */
@Injectable()
export class EvidenceService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async summary(userId: string, spaceId: string, from: string, to: string): Promise<EvidenceSummary> {
    const g = await this.gather(userId, spaceId, from, to);
    return { from, to, entries: g.entries.length, documents: g.versions.length, documentBytes: g.versions.reduce((s, v) => s + v.sizeBytes, 0) };
  }

  async build(userId: string, spaceId: string, input: EvidenceInput): Promise<Buffer> {
    const g = await this.gather(userId, spaceId, input.from, input.to);
    const labels = { ...DEFAULT_LABELS, ...input.labels };
    const names = input.names ?? {};
    const accountName = (l: { name: string | null; templateKey: string | null; code: string }) => l.name ?? (l.templateKey ? names[l.templateKey] : undefined) ?? l.code;
    const now = this.clock.now();

    // Each version once, under a name that says which entry it proves.
    const docPath = new Map<string, string>();
    for (const v of g.versions) {
      const entry = g.entries.find((e) => e.id === v.entryId)!;
      docPath.set(`${v.attachmentId}:${v.version}`, `documents/${entry.entryDate}_${entry.id.slice(0, 8)}_${v.attachmentId.slice(0, 8)}_v${v.version}_${safeName(v.filename)}`);
    }
    const linesOf = (entryId: string) => g.lines.filter((l) => l.entryId === entryId).sort((a, b) => a.lineNo - b.lineNo);
    const docsOf = (entryId: string) => g.versions.filter((v) => v.entryId === entryId);
    const currentOf = new Map<string, number>();
    for (const v of g.versions) currentOf.set(v.attachmentId, Math.max(currentOf.get(v.attachmentId) ?? 0, v.version));

    // entries.csv: one row per line, every amount exact.
    const csvRows = [
      ['date', 'entry_id', 'description', 'line', 'account_code', 'account', 'debit', 'credit', 'currency', 'documents'],
      ...g.entries.flatMap((e) =>
        linesOf(e.id).map((l) => [
          e.entryDate,
          e.id,
          safeText(e.description),
          String(l.lineNo),
          l.code,
          safeText(accountName(l)),
          l.direction === 'debit' ? minorToDecimal(l.amountMinor.toString()) : '',
          l.direction === 'credit' ? minorToDecimal(l.amountMinor.toString()) : '',
          e.currency,
          String(new Set(docsOf(e.id).map((v) => v.attachmentId)).size),
        ]),
      ),
    ];
    const csv = Buffer.from(`﻿${csvRows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`, 'utf8');

    // index.html: readable on its own, every document a relative link inside the package.
    const rows = g.entries
      .map((e) => {
        const lines = linesOf(e.id)
          .map((l) => `<tr><td></td><td>${escape(accountName(l))} <small>${escape(l.code)}</small></td><td class="n">${l.direction === 'debit' ? minorToDecimal(l.amountMinor.toString()) : ''}</td><td class="n">${l.direction === 'credit' ? minorToDecimal(l.amountMinor.toString()) : ''}</td></tr>`)
          .join('');
        const docs = docsOf(e.id);
        const docList = docs.length
          ? docs
              .map((v) => {
                const path = docPath.get(`${v.attachmentId}:${v.version}`)!;
                return `<a href="${escape(encodeURI(path))}">${escape(v.label ?? v.filename)}</a> <small>(${escape(labels.version)} ${v.version}${v.version === currentOf.get(v.attachmentId) ? ' ✓' : ''})</small>`;
              })
              .join(' · ')
          : `<small>${escape(labels.noDocuments)}</small>`;
        return `<tr class="e"><td>${escape(e.entryDate)}</td><td colspan="3"><strong>${escape(e.description)}</strong><br>${docList}</td></tr>${lines}`;
      })
      .join('');
    const title = `${labels.title} — ${g.space.name ?? ''}`;
    const html = Buffer.from(
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>` +
        `<style>body{font:14px/1.5 system-ui,sans-serif;max-width:860px;margin:32px auto;padding:0 16px;color:#111}table{width:100%;border-collapse:collapse}td,th{padding:4px 6px;border-bottom:1px solid #eee;text-align:left;vertical-align:top}.n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}tr.e td{border-top:1px solid #999;padding-top:10px}small{color:#555}</style></head><body>` +
        `<h1>${escape(title)}</h1><p>${escape(labels.period)}: ${escape(input.from)} – ${escape(input.to)} · ${escape(g.space.functionalCurrency)}<br>${escape(labels.generated)}: ${escape(now.toISOString())}<br>${escape(labels.entries)}: ${g.entries.length} · ${escape(labels.documents)}: ${g.versions.length}</p>` +
        `<table><thead><tr><th>${escape(labels.date)}</th><th>${escape(labels.description)} / ${escape(labels.account)}</th><th class="n">${escape(labels.debit)}</th><th class="n">${escape(labels.credit)}</th></tr></thead><tbody>${rows}</tbody></table>` +
        `<p><small>${escape(labels.verify)}</small></p></body></html>`,
      'utf8',
    );

    const docFiles = g.versions.map((v) => ({ path: docPath.get(`${v.attachmentId}:${v.version}`)!, data: v.content }));
    const listed = [{ path: 'index.html', data: html }, { path: 'entries.csv', data: csv }, ...docFiles];
    const manifest = {
      format: 'ufe-evidence-1',
      space: { id: g.space.id, name: g.space.name, currency: g.space.functionalCurrency },
      period: { from: input.from, to: input.to },
      generatedAt: now.toISOString(),
      totals: {
        entries: g.entries.length,
        lines: g.lines.length,
        documents: g.versions.length,
        debitMinor: g.lines.filter((l) => l.direction === 'debit').reduce((s, l) => s + l.amountMinor, 0n).toString(),
        creditMinor: g.lines.filter((l) => l.direction === 'credit').reduce((s, l) => s + l.amountMinor, 0n).toString(),
      },
      entries: g.entries.map((e) => ({
        id: e.id,
        date: e.entryDate,
        description: e.description,
        source: e.source,
        reversesEntryId: e.reversesEntryId,
        lines: linesOf(e.id).map((l) => ({ lineNo: l.lineNo, accountId: l.accountId, accountCode: l.code, account: accountName(l), direction: l.direction, amountMinor: l.amountMinor.toString() })),
        documents: docsOf(e.id).map((v) => ({
          attachmentId: v.attachmentId,
          label: v.label,
          version: v.version,
          current: v.version === currentOf.get(v.attachmentId),
          path: docPath.get(`${v.attachmentId}:${v.version}`)!,
          filename: v.filename,
          contentType: v.contentType,
          sizeBytes: v.sizeBytes,
          sha256: v.sha256,
        })),
      })),
      // Every other file in the package, with the hash a reviewer can check it against.
      files: listed.map((f) => ({ path: f.path, sizeBytes: f.data.length, sha256: sha(f.data) })),
    };
    return zip([{ path: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') }, ...listed], now);
  }

  /** Everything in the period the reader may see: row-level security leaves out what is private to others. */
  private async gather(userId: string, spaceId: string, from: string, to: string): Promise<Gathered> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    if (from > to) throw new AppError(HttpStatus.BAD_REQUEST, 'period_invalid', 'A period starts before it ends.');
    if (to > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A package covers today or before.');
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
    if (days > MAX_PACKAGE_DAYS) throw new AppError(HttpStatus.BAD_REQUEST, 'period_too_long', `A package covers at most ${MAX_PACKAGE_DAYS} days.`);

    const entries = await this.db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.spaceId, spaceId), gte(journalEntries.entryDate, from), lte(journalEntries.entryDate, to)))
      .orderBy(asc(journalEntries.entryDate), asc(journalEntries.createdAt));
    const ids = entries.map((e) => e.id);
    const lines = ids.length
      ? await this.db
          .select({
            entryId: journalLines.entryId,
            lineNo: journalLines.lineNo,
            accountId: journalLines.accountId,
            direction: journalLines.direction,
            amountMinor: journalLines.amountMinor,
            code: accounts.code,
            name: accounts.name,
            templateKey: accounts.templateKey,
          })
          .from(journalLines)
          .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
          .where(inArray(journalLines.entryId, ids))
      : [];
    const versions = ids.length
      ? await this.db
          .select({
            entryId: attachments.entryId,
            attachmentId: attachments.id,
            label: attachments.label,
            version: attachmentVersions.version,
            documentId: documents.id,
            filename: documents.filename,
            contentType: documents.contentType,
            sizeBytes: documents.sizeBytes,
            sha256: documents.sha256,
            content: documents.content,
          })
          .from(attachments)
          .innerJoin(attachmentVersions, eq(attachmentVersions.attachmentId, attachments.id))
          .innerJoin(documents, eq(documents.id, attachmentVersions.documentId))
          .where(and(eq(attachments.spaceId, spaceId), inArray(attachments.entryId, ids)))
          .orderBy(asc(attachments.createdAt), asc(attachmentVersions.version))
      : [];
    return {
      space: { id: space.id, name: space.name, functionalCurrency: space.functionalCurrency },
      entries,
      lines,
      versions: versions.map((v) => ({ ...v, entryId: v.entryId! })),
    };
  }
}
