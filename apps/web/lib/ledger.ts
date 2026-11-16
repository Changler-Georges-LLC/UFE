import type { Messages } from './i18n';

export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';

export type MoneyKind = 'cash' | 'bank' | 'debit_card' | 'credit_card' | 'savings' | 'prepaid' | 'payment';
export const MONEY_KINDS: MoneyKind[] = ['cash', 'bank', 'debit_card', 'credit_card', 'savings', 'prepaid', 'payment'];

export interface LedgerAccount {
  id: string;
  parentId: string | null;
  code: string;
  type: AccountType;
  templateKey: string | null;
  name: string | null;
  isGroup: boolean;
  moneyKind?: MoneyKind | null;
  /** US-033: 'space' is seen by the whole space; anything else by its owner alone. */
  visibility?: 'space' | 'selected' | 'private';
  ownerUserId?: string | null;
  /** US-034: set for the asker's own accounts — the members each is shared with by name. */
  sharedWith?: string[] | null;
  institution?: string | null;
  archived: boolean;
  /** DEV-027: set on a category merged into another. */
  mergedIntoId?: string | null;
  /** DEV-027: a category UFE posts to on its own; renamed, never archived or merged away. */
  required?: boolean;
  balanceMinor: string;
  /** FR-026: the currency the account is held in. */
  currency?: string;
  /** FR-024: for an account held in another currency, its balance in that currency. */
  foreignBalanceMinor?: string | null;
}

export type ReversalReason = 'duplicate' | 'wrong_amount' | 'wrong_account' | 'wrong_date' | 'not_mine' | 'other';
export const REVERSAL_REASONS: ReversalReason[] = ['duplicate', 'wrong_amount', 'wrong_account', 'wrong_date', 'not_mine', 'other'];

export interface LedgerEntry {
  id: string;
  date: string;
  description: string;
  currency: string;
  reversesEntryId?: string | null;
  reversedByEntryId?: string | null;
  reversalReason?: ReversalReason | null;
  reversalNote?: string | null;
  isTransfer?: boolean;
  /** FR-024, AC-02.8: an entry made in another currency keeps that currency, its rate and the rate's source. */
  fx?: { currency: string; rate: string; rateSource: string } | null;
  /** US-121: the cost centre and project its income and expense lines are in. */
  dimensions?: { costCentreId: string | null; projectId: string | null };
  lines: { lineNo: number; accountId: string; direction: 'debit' | 'credit'; amountMinor: string; foreignAmountMinor?: string }[];
}

/** Only an entry that is neither a reversal nor already reversed can be reversed (FR-017). */
export function canBeReversed(entry: Pick<LedgerEntry, 'reversesEntryId' | 'reversedByEntryId'>): boolean {
  return !entry.reversesEntryId && !entry.reversedByEntryId;
}

export const TYPE_ORDER: AccountType[] = ['asset', 'liability', 'equity', 'income', 'expense'];

/** A template account is named in the reader's language; a renamed one keeps its own name. */
export function accountName(account: Pick<LedgerAccount, 'name' | 'templateKey' | 'code'>, names: Messages['accountNames']): string {
  if (account.name) return account.name;
  const key = account.templateKey as keyof Messages['accountNames'] | null;
  return (key && names[key]) || account.code;
}

/**
 * US-009: "money leaves A and goes to B" is the whole of double entry for a person who does not
 * keep books. It lands as a debit on B and a credit on A, for the same amount.
 */
export function movementLines(fromId: string, toId: string, amountMinor: string) {
  return [
    { accountId: toId, direction: 'debit' as const, amountMinor },
    { accountId: fromId, direction: 'credit' as const, amountMinor },
  ];
}

/** How a two-line entry reads back: where it left and where it arrived. */
export function describeMovement(entry: LedgerEntry): { fromId: string; toId: string; amountMinor: string } | null {
  if (entry.lines.length !== 2) return null;
  const debit = entry.lines.find((l) => l.direction === 'debit');
  const credit = entry.lines.find((l) => l.direction === 'credit');
  if (!debit || !credit) return null;
  return { fromId: credit.accountId, toId: debit.accountId, amountMinor: debit.amountMinor };
}

/** The sum of one side of an entry: what moved, whatever the number of lines. */
export function entryTotalMinor(entry: LedgerEntry): string {
  return entry.lines
    .filter((l) => l.direction === 'debit')
    .reduce((sum, l) => sum + BigInt(l.amountMinor), 0n)
    .toString();
}

export interface DraftLine {
  accountId: string;
  direction: 'debit' | 'credit';
  /** Integer minor units as text, or null while what was typed is not yet an amount. */
  amountMinor: string | null;
}

export interface BalanceCheck {
  debitsMinor: string;
  creditsMinor: string;
  /** Debits minus credits; zero when the entry balances. */
  differenceMinor: string;
  balanced: boolean;
}

/** US-010: the same rule the database enforces, computed as the person types. */
export function checkBalance(lines: DraftLine[]): BalanceCheck {
  let debits = 0n;
  let credits = 0n;
  for (const l of lines) {
    if (!l.amountMinor) continue;
    if (l.direction === 'debit') debits += BigInt(l.amountMinor);
    else credits += BigInt(l.amountMinor);
  }
  return {
    debitsMinor: debits.toString(),
    creditsMinor: credits.toString(),
    differenceMinor: (debits - credits).toString(),
    balanced: debits === credits && debits > 0n,
  };
}

/** FR-027: only money accounts (cash, banks, cards, wallets) take part in a transfer. */
export function transferAccounts(accounts: LedgerAccount[]): LedgerAccount[] {
  return accounts.filter((a) => a.moneyKind && !a.isGroup && !a.archived);
}

export type CashCountReason = 'earlier_miscount' | 'unrecorded_spending' | 'unrecorded_income' | 'change_error' | 'loss_or_theft' | 'other';
export const CASH_COUNT_REASONS: CashCountReason[] = [
  'earlier_miscount',
  'unrecorded_spending',
  'unrecorded_income',
  'change_error',
  'loss_or_theft',
  'other',
];

/** US-015: counted minus expected, exactly; negative is short, positive is over. */
export function cashVariance(expectedMinor: string, countedMinor: string | null): string | null {
  return countedMinor === null ? null : (BigInt(countedMinor) - BigInt(expectedMinor)).toString();
}

/** DEV-027: categories as the categories page shows them — live ones by kind, then the archived. */
export function categoryGroups(accounts: LedgerAccount[]): { expense: LedgerAccount[]; income: LedgerAccount[]; archived: LedgerAccount[] } {
  const categories = accounts.filter((a) => (a.type === 'expense' || a.type === 'income') && !a.isGroup);
  return {
    expense: categories.filter((a) => a.type === 'expense' && !a.archived),
    income: categories.filter((a) => a.type === 'income' && !a.archived),
    archived: categories.filter((a) => a.archived),
  };
}
