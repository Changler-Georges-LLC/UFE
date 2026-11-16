import type { ImportFallbackPath, ImportFallbackReason, ParseConfidence } from '@ufe/shared';

/** US-060: a notebook page, row by row, and what the API makes of it before anything is written. */
export const ROW_STATUSES = ['new', 'already_recorded', 'refused'] as const;
export const ROW_REASONS = ['date_in_future', 'period_locked', 'category_not_found', 'category_mismatch', 'category_missing'] as const;

export interface RowPreview {
  row: number;
  status: (typeof ROW_STATUSES)[number];
  reason: (typeof ROW_REASONS)[number] | null;
  possibleDuplicate: { entryId: string; description: string } | null;
  categoryAccountId: string | null;
}

export interface NotebookPreview {
  rows: RowPreview[];
  counts: { new: number; alreadyRecorded: number; refused: number; possibleDuplicates: number };
}

export interface BatchView {
  id: string;
  source: string;
  status: 'running' | 'completed';
  templateVersion: string;
  /** FR-268: how sure the reading was. */
  parseConfidence: ParseConfidence;
  /** US-117: the registered template behind `templateVersion`, when one read the file. */
  template: { institution: string; version: number } | null;
  moneyAccountId: string | null;
  fileName: string | null;
  rowCount: number;
  confirmedCount: number;
  writtenCount: number;
  alreadyRecordedCount: number;
  progress: { done: number; total: number };
  unreadable: { line: number; reason: string; raw: string }[];
  createdAt: string;
}

/** US-061: which column holds what. */
export const MAPPED_COLUMNS = ['date', 'description', 'amount', 'out', 'in', 'reference'] as const;
export type Mapping = Partial<Record<(typeof MAPPED_COLUMNS)[number], number>>;

/** US-117 / FR-265: the template registry, as `GET /imports/templates` returns it. */
export interface Institution {
  id: string;
  name: string;
  sample: boolean;
  versions: { version: number; status: 'current' | 'previous'; templateVersion: string; headers: string[] }[];
}

export interface FilePreview {
  template: { institution: string; name: string; version: number; status: 'current' | 'previous'; sample: boolean; templateVersion: string } | null;
  fallback: { reason: ImportFallbackReason; offers: ImportFallbackPath[] } | null;
  confidence: ParseConfidence | null;
  manualOffered: boolean;
  header: string[];
  mapping: Mapping;
  mappingComplete: boolean;
  sample: { line: number; date: string; description: string; amountMinor: string; direction: 'in' | 'out' }[];
  counts: { readable: number; new: number; alreadyRecorded: number; refused: number; unreadable: number; possibleDuplicates: number };
  unreadable: { line: number; reason: 'date' | 'amount' | 'columns'; raw: string }[];
  refused: { line: number; reason: (typeof ROW_REASONS)[number] }[];
  possibleDuplicates: { line: number; entryId: string; description: string }[];
}
