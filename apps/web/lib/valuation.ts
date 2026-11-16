import type { ValuationMethod } from '@ufe/shared';

/** US-122: each class of items, its method, and what each method would make of its stock. */
export interface ClassView {
  id: string | null;
  name: string | null;
  method: ValuationMethod;
  current: { version: number; decidedOn: string; reviewerName: string } | null;
  itemCount: number;
  bookMinor: string;
  costsAsOf: string | null;
  consequences: { method: ValuationMethod; valueMinor: string; effectMinor: string }[];
  history: { version: number; method: ValuationMethod; decidedOn: string; reviewerName: string; reason: string | null; effectMinor: string; entryId: string | null }[];
}

export const VALUATION_ERRORS = ['method_unchanged', 'class_name_taken', 'class_change_changes_method', 'class_not_found', 'method_changed_meanwhile', 'validation_failed', 'generic'] as const;
