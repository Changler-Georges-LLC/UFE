/** US-067: one line of the audit trail, as the API gives it to the space's owner. */
export interface AuditEvent {
  id: string;
  seq: number;
  at: string;
  action: 'insert' | 'update' | 'delete';
  objectTable: string;
  objectId: string | null;
  hidden: boolean;
  actor: { id: string; email: string } | null;
  requestId: string | null;
  beforeHash: string | null;
  afterHash: string | null;
  changed: string[] | null;
}

/** The records a person recognises by name; every other one is "another record". */
export const AUDIT_OBJECTS = [
  'journal_entries',
  'accounts',
  'spaces',
  'memberships',
  'invitations',
  'account_shares',
  'sales',
  'sale_payments',
  'customers',
  'suppliers',
  'supplier_bills',
  'bill_payments',
  'obligations',
  'debts',
  'goals',
  'goal_events',
  'assets',
  'asset_valuations',
  'attachments',
  'attachment_versions',
  'documents',
  'period_closes',
  'reconciliations',
  'cash_counts',
  'spends',
  'income_records',
  'payslips',
  'budgets',
  'holds',
  'items',
  'stock_movements',
  'import_batches',
  'statement_imports',
  'onboarding_progress',
] as const;

/** The kinds a person filters by most; everything else is under "all". */
export const AUDIT_FILTERS = ['journal_entries', 'accounts', 'attachments', 'memberships', 'period_closes'] as const;

/** Where a record can be opened, when it has a page of its own. */
export function auditHref(table: string, id: string): string | null {
  if (table === 'journal_entries') return `/libro/asientos/${id}`;
  if (table === 'obligations') return `/documentos?para=obligation:${id}`;
  if (table === 'assets') return `/documentos?para=asset:${id}`;
  return null;
}
