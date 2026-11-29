import type { LedgerAccount } from './ledger';

export interface DocumentView {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
}

export interface SpendView {
  id: string;
  payee: string | null;
  spentOn: string;
  paymentAccountId: string;
  totalMinor: string;
  note: string | null;
  lines: { lineNo: number; categoryAccountId: string; amountMinor: string }[];
  receipts: DocumentView[];
  refundedMinor: string;
  refunds: { id: string; refundedOn: string; totalMinor: string; reversalEntryId: string | null }[];
  entryId: string;
  reversalEntryId: string | null;
  createdAt: string;
}

export interface CategoryMonth {
  month: string;
  totalMinor: string;
  categories: { categoryAccountId: string; amountMinor: string; spentMinor: string; refundedMinor: string; count: number }[];
}

export const RECEIPT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'];
export const MAX_RECEIPT_BYTES = 4 * 1024 * 1024;

/** What a receipt upload would be refused for, before it is sent; null if it can go. */
export function receiptProblem(file: { type: string; size: number }): 'type' | 'size' | null {
  if (!RECEIPT_TYPES.includes(file.type)) return 'type';
  if (file.size > MAX_RECEIPT_BYTES) return 'size';
  return null;
}

/**
 * The same largest-remainder allocation the API applies (INV-14), so the form shows the parts that
 * will be saved: a three-way split of RD$1,000.00 shows 333.34 / 333.33 / 333.33.
 */
export function allocate(total: bigint, weights: bigint[]): bigint[] {
  if (weights.length === 0 || weights.some((w) => w <= 0n)) return weights.map(() => 0n);
  const sum = weights.reduce((s, w) => s + w, 0n);
  const parts = weights.map((w) => (total * w) / sum);
  let left = total - parts.reduce((s, p) => s + p, 0n);
  const order = weights
    .map((w, i) => ({ i, remainder: (total * w) % sum }))
    .sort((a, b) => (a.remainder === b.remainder ? a.i - b.i : a.remainder > b.remainder ? -1 : 1));
  for (const { i } of order) {
    if (left === 0n) break;
    parts[i]! += 1n;
    left -= 1n;
  }
  return parts;
}

/**
 * Expense accounts that are not something you buy: payroll deductions land there from a payslip,
 * and cash over/short from a cash count. They stay in the ledger, just not in this list.
 */
const NOT_PURCHASES = new Set(['income_tax', 'health_contribution', 'pension_contribution', 'other_deductions', 'cash_over_short']);

/** Categories a purchase can be for: postable expense accounts you would actually spend on. */
export function spendCategories(accounts: LedgerAccount[]): LedgerAccount[] {
  return accounts.filter((a) => a.type === 'expense' && !a.isGroup && !a.archived && !NOT_PURCHASES.has(a.templateKey ?? ''));
}

/** What a purchase can be paid with: any money account still in use, a credit card included. */
export function payFromAccounts(accounts: LedgerAccount[]): LedgerAccount[] {
  return accounts.filter((a) => a.moneyKind && !a.isGroup && !a.archived);
}

/** Sends a receipt as the request body itself; the API checks its bytes, not just this type. */
export async function uploadReceipt(spaceId: string, spendId: string, file: File): Promise<UploadResult> {
  return uploadDocument(`/v1/spaces/${spaceId}/spending/${spendId}/receipts`, file);
}

/** Sends a document — a receipt, an appraisal — to `path` as the body itself, with its name in X-Filename. */
/** `full`: the space has no room left for the file (FR-130), as opposed to the file itself being too big. */
export type UploadResult = 'ok' | 'type' | 'size' | 'full' | 'error';

export async function uploadDocument(path: string, file: File, headers: Record<string, string> = {}): Promise<UploadResult> {
  const problem = receiptProblem(file);
  if (problem) return problem;
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': file.type, 'x-filename': encodeURIComponent(file.name), ...headers },
    credentials: 'same-origin',
    body: file,
  }).catch(() => null);
  if (res?.ok) return 'ok';
  if (res?.status === 413) {
    const code = ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    return code === 'storage_full' ? 'full' : 'size';
  }
  if (res?.status === 415) return 'type';
  return 'error';
}

/** US-021: what can still come back for a purchase — what was paid, less what already did. */
export function refundable(spend: Pick<SpendView, 'totalMinor' | 'refundedMinor'>): bigint {
  const left = BigInt(spend.totalMinor) - BigInt(spend.refundedMinor);
  return left > 0n ? left : 0n;
}
