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
  parseConfidence: string;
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

export interface FilePreview {
  header: string[];
  mapping: Mapping;
  mappingComplete: boolean;
  sample: { line: number; date: string; description: string; amountMinor: string; direction: 'in' | 'out' }[];
  counts: { readable: number; new: number; alreadyRecorded: number; refused: number; unreadable: number; possibleDuplicates: number };
  unreadable: { line: number; reason: 'date' | 'amount' | 'columns'; raw: string }[];
  refused: { line: number; reason: (typeof ROW_REASONS)[number] }[];
  possibleDuplicates: { line: number; entryId: string; description: string }[];
}
