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
  templateVersion: string;
  parseConfidence: string;
  moneyAccountId: string | null;
  rowCount: number;
  writtenCount: number;
  alreadyRecordedCount: number;
  createdAt: string;
}
