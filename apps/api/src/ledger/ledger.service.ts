import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Account, AccountType, accounts, JournalEntry, journalEntries, journalLines, User } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';

export interface AccountView {
  id: string;
  parentId: string | null;
  code: string;
  type: AccountType;
  templateKey: string | null;
  name: string | null;
  isGroup: boolean;
  archived: boolean;
  /** FR-019: the sum of the account's lines, on its normal side, in minor units. Never stored. */
  balanceMinor: string;
}

export interface LineInput {
  accountId: string;
  direction: 'debit' | 'credit';
  amountMinor: string;
}

export interface EntryInput {
  date: string;
  description: string;
  lines: LineInput[];
}

export interface EntryView {
  id: string;
  date: string;
  description: string;
  currency: string;
  source: JournalEntry['source'];
  actorUserId: string;
  createdAt: string;
  lines: { lineNo: number; accountId: string; direction: 'debit' | 'credit'; amountMinor: string }[];
}

/** Assets and expenses grow with debits; the others grow with credits. */
const DEBIT_NORMAL: ReadonlySet<AccountType> = new Set(['asset', 'expense']);

/** SQLSTATEs raised by the ledger triggers in migration 0005, mapped to the typed errors. */
const DB_REFUSALS: Record<string, { status: HttpStatus; code: string; message: string }> = {
  UF001: { status: HttpStatus.BAD_REQUEST, code: 'entry_unbalanced', message: 'Debits must equal credits.' },
  UF002: { status: HttpStatus.CONFLICT, code: 'entry_immutable', message: 'Journal entries cannot be changed.' },
  UF003: { status: HttpStatus.BAD_REQUEST, code: 'account_not_in_space', message: 'Account belongs to another space.' },
  UF004: { status: HttpStatus.BAD_REQUEST, code: 'account_not_postable', message: 'This account cannot receive entries.' },
  UF005: { status: HttpStatus.BAD_REQUEST, code: 'currency_mismatch', message: 'Entry currency differs from the space.' },
};

function dbRefusal(err: unknown): AppError | null {
  const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  const refusal = code ? DB_REFUSALS[code] : undefined;
  return refusal ? new AppError(refusal.status, refusal.code, refusal.message) : null;
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
}

/** Order-independent fingerprint of a request, so a replay matches however the JSON was written. */
function requestHash(input: EntryInput): string {
  const canonical = JSON.stringify([
    input.date,
    input.description,
    input.lines.map((l) => [l.accountId, l.direction, l.amountMinor]),
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

@Injectable()
export class LedgerService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async listAccounts(userId: string, spaceId: string): Promise<AccountView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const rows = await this.db
      .select({
        account: accounts,
        debits: sql<string>`coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'debit'), 0)::text`,
        credits: sql<string>`coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'credit'), 0)::text`,
      })
      .from(accounts)
      .leftJoin(journalLines, eq(journalLines.accountId, accounts.id))
      .where(eq(accounts.spaceId, spaceId))
      .groupBy(accounts.id)
      .orderBy(asc(accounts.code));
    return rows.map(({ account, debits, credits }) => {
      const net = BigInt(debits) - BigInt(credits);
      return {
        id: account.id,
        parentId: account.parentId,
        code: account.code,
        type: account.type,
        templateKey: account.templateKey,
        name: account.name,
        isGroup: account.isGroup,
        archived: account.archivedAt !== null,
        balanceMinor: (DEBIT_NORMAL.has(account.type) ? net : -net).toString(),
      };
    });
  }

  /**
   * US-009 / FR-013–015, FR-018. Posts one balanced entry. The checks here give typed errors;
   * the database checks the same rules again, so nothing unbalanced can be written by any path.
   */
  async post(actor: User, spaceId: string, idempotencyKey: string, input: EntryInput): Promise<EntryView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const hash = requestHash(input);

    const replay = await this.findByKey(spaceId, idempotencyKey);
    if (replay) return this.replayOrConflict(replay, hash);

    this.assertBalanced(input.lines);
    await this.assertPostable(spaceId, input.lines);

    try {
      const entryId = await this.db.transaction(async (tx) => {
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.date,
            description: input.description,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey,
            requestHash: hash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values(
          input.lines.map((l, i) => ({
            entryId: entry!.id,
            lineNo: i + 1,
            accountId: l.accountId,
            direction: l.direction,
            amountMinor: BigInt(l.amountMinor),
          })),
        );
        return entry!.id;
      });
      return (await this.entriesByIds([entryId]))[0]!;
    } catch (err) {
      // Two requests with one key raced; the loser answers like a replay.
      if (isUniqueViolation(err)) {
        const winner = await this.findByKey(spaceId, idempotencyKey);
        if (winner) return this.replayOrConflict(winner, hash);
      }
      throw dbRefusal(err) ?? err;
    }
  }

  async listEntries(userId: string, spaceId: string, limit: number): Promise<EntryView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const recent = await this.db
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(eq(journalEntries.spaceId, spaceId))
      .orderBy(desc(journalEntries.entryDate), desc(journalEntries.createdAt))
      .limit(limit);
    return this.entriesByIds(recent.map((r) => r.id));
  }

  private assertBalanced(lines: LineInput[]): void {
    let debits = 0n;
    let credits = 0n;
    for (const l of lines) {
      if (l.direction === 'debit') debits += BigInt(l.amountMinor);
      else credits += BigInt(l.amountMinor);
    }
    if (debits !== credits) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'entry_unbalanced', 'Debits must equal credits.', {
        debitsMinor: debits.toString(),
        creditsMinor: credits.toString(),
      });
    }
  }

  private async assertPostable(spaceId: string, lines: LineInput[]): Promise<void> {
    const ids = [...new Set(lines.map((l) => l.accountId))];
    const found = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), inArray(accounts.id, ids)));
    const byId = new Map<string, Account>(found.map((a) => [a.id, a]));
    for (const id of ids) {
      const account = byId.get(id);
      // An account of another space looks exactly like one that does not exist.
      if (!account) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Unknown account for this space.', {
          accountId: id,
        });
      }
      if (account.isGroup || account.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'This account cannot receive entries.', {
          accountId: id,
        });
      }
    }
  }

  private async findByKey(spaceId: string, key: string): Promise<JournalEntry | undefined> {
    const [row] = await this.db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.spaceId, spaceId), eq(journalEntries.idempotencyKey, key)));
    return row;
  }

  /** FR-018: the same key and body return the original entry; a different body is refused. */
  private async replayOrConflict(existing: JournalEntry, hash: string): Promise<EntryView> {
    if (existing.requestHash !== hash) {
      throw new AppError(
        HttpStatus.CONFLICT,
        'idempotency_key_reused',
        'This idempotency key was already used for a different entry.',
      );
    }
    return (await this.entriesByIds([existing.id]))[0]!;
  }

  private async entriesByIds(ids: string[]): Promise<EntryView[]> {
    if (ids.length === 0) return [];
    const [entries, lines] = await Promise.all([
      this.db.select().from(journalEntries).where(inArray(journalEntries.id, ids)),
      this.db.select().from(journalLines).where(inArray(journalLines.entryId, ids)).orderBy(asc(journalLines.lineNo)),
    ]);
    const byId = new Map(entries.map((e) => [e.id, e]));
    return ids.flatMap((id) => {
      const e = byId.get(id);
      if (!e) return [];
      return [
        {
          id: e.id,
          date: e.entryDate,
          description: e.description,
          currency: e.currency,
          source: e.source,
          actorUserId: e.actorUserId,
          createdAt: e.createdAt.toISOString(),
          lines: lines
            .filter((l) => l.entryId === id)
            .map((l) => ({
              lineNo: l.lineNo,
              accountId: l.accountId,
              direction: l.direction,
              amountMinor: l.amountMinor.toString(),
            })),
        },
      ];
    });
  }
}
