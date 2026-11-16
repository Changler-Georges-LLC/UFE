import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Account, AccountType, accounts, ReversalReason } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { RequestDb } from '../db/request-db';
import { Privacy } from '../db/privacy';

export interface DrillLine {
  lineId: string;
  entryId: string;
  lineNo: number;
  accountId: string;
  date: string;
  description: string;
  direction: 'debit' | 'credit';
  amountMinor: string;
  /** The line's effect on this account's balance, on its normal side: positive grows it. */
  effectMinor: string;
  /** The account's balance right after this line, in posting order (FR-023). */
  runningBalanceMinor: string;
  reversesEntryId: string | null;
  reversedByEntryId: string | null;
  reversalReason: ReversalReason | null;
}

export interface DrillDown {
  account: Pick<Account, 'id' | 'code' | 'type' | 'templateKey' | 'name' | 'isGroup' | 'moneyKind' | 'institution'> & {
    archived: boolean;
  };
  currency: string;
  /** AC-02.5: the balance, and the sum of every line below, which must be equal. */
  balanceMinor: string;
  totalLines: number;
  lines: DrillLine[];
  nextCursor: string | null;
}

const DEBIT_NORMAL: ReadonlySet<AccountType> = new Set(['asset', 'expense']);

type Cursor = [date: string, createdAt: string, entryId: string, lineNo: number];

function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

function decodeCursor(raw: string): Cursor {
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      Array.isArray(c) &&
      c.length === 4 &&
      /^\d{4}-\d{2}-\d{2}$/.test(String(c[0])) &&
      typeof c[1] === 'string' &&
      /^[0-9a-f-]{36}$/.test(String(c[2])) &&
      Number.isInteger(c[3])
    ) {
      return c as Cursor;
    }
  } catch {
    // fall through
  }
  throw new AppError(HttpStatus.BAD_REQUEST, 'invalid_cursor', 'This page cursor is not valid.');
}

interface RawLine {
  line_id: string;
  entry_id: string;
  line_no: number;
  account_id: string;
  entry_date: string;
  created_at: string;
  description: string;
  direction: 'debit' | 'credit';
  amount_minor: string;
  running_net: string;
  reverses_entry_id: string | null;
  reversed_by: string | null;
  reversal_reason: ReversalReason | null;
}

/**
 * US-012 / FR-023: from any figure to the exact entries that produced it. A group account's figure
 * is the sum of everything beneath it, so its drill-down covers all of its descendants.
 */
@Injectable()
export class DrillDownService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly spaces: SpacesService,
    private readonly requestDb: RequestDb,
    private readonly privacy: Privacy,
  ) {}

  async lines(
    userId: string,
    spaceId: string,
    accountId: string,
    page: { limit: number; cursor?: string; order: 'newest' | 'oldest' },
  ): Promise<DrillDown> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const [account] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, accountId), eq(accounts.spaceId, spaceId)));
    if (!account) return this.privacy.accountNotFound(userId, spaceId, accountId, 'read');
    // FR-072: a shared account's lines are the household's — the asker's private entries are not among
    // them, so the running balance agrees with the figure shown everywhere else.
    const read = async (): Promise<DrillDown> => {
      const cursor = page.cursor ? decodeCursor(page.cursor) : null;
      const sign = DEBIT_NORMAL.has(account.type) ? 1n : -1n;

      const newest = page.order === 'newest';
      const after = cursor
        ? newest
          ? sql`where (entry_date, created_at, entry_id, line_no) < (${cursor[0]}::date, ${cursor[1]}::timestamptz, ${cursor[2]}::uuid, ${cursor[3]})`
          : sql`where (entry_date, created_at, entry_id, line_no) > (${cursor[0]}::date, ${cursor[1]}::timestamptz, ${cursor[2]}::uuid, ${cursor[3]})`
        : sql``;
      const order = newest
        ? sql`order by entry_date desc, created_at desc, entry_id desc, line_no desc`
        : sql`order by entry_date, created_at, entry_id, line_no`;

      const result = await this.db.execute(sql`
        with recursive tree as (
          select id from accounts where id = ${accountId} and space_id = ${spaceId}
          union all
          select a.id from accounts a join tree t on a.parent_id = t.id
        ),
        l as (
          select jl.id as line_id, jl.entry_id, jl.line_no, jl.account_id, jl.direction,
                 jl.amount_minor::text as amount_minor,
                 je.entry_date, je.created_at, je.description, je.reverses_entry_id, je.reversal_reason,
                 (select r.id from journal_entries r where r.reverses_entry_id = je.id) as reversed_by,
                 sum(case when jl.direction = 'debit' then jl.amount_minor else -jl.amount_minor end)
                   over (order by je.entry_date, je.created_at, jl.entry_id, jl.line_no
                         rows between unbounded preceding and current row)::text as running_net
            from journal_lines jl
            join journal_entries je on je.id = jl.entry_id
           where jl.account_id in (select id from tree)
        )
        select line_id, entry_id, line_no, account_id, entry_date::text as entry_date,
               to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
               description, direction, amount_minor, running_net, reverses_entry_id, reversed_by, reversal_reason
          from l ${after} ${order}
         limit ${page.limit + 1}
      `);
      const totals = await this.db.execute(sql`
        with recursive tree as (
          select id from accounts where id = ${accountId} and space_id = ${spaceId}
          union all
          select a.id from accounts a join tree t on a.parent_id = t.id
        )
        select count(*)::int as n,
               coalesce(sum(case when direction = 'debit' then amount_minor else -amount_minor end), 0)::text as net
          from journal_lines where account_id in (select id from tree)
      `);

      const raw = result.rows as unknown as RawLine[];
      const hasMore = raw.length > page.limit;
      const rows = raw.slice(0, page.limit);
      const total = totals.rows[0] as { n: number; net: string };
      const last = rows.at(-1);

      return {
        account: {
          id: account.id,
          code: account.code,
          type: account.type,
          templateKey: account.templateKey,
          name: account.name,
          isGroup: account.isGroup,
          moneyKind: account.moneyKind,
          institution: account.institution,
          archived: account.archivedAt !== null,
        },
        currency: space.functionalCurrency,
        balanceMinor: (BigInt(total.net) * sign).toString(),
        totalLines: Number(total.n),
        lines: rows.map((r) => {
          const amount = BigInt(r.amount_minor);
          return {
            lineId: r.line_id,
            entryId: r.entry_id,
            lineNo: Number(r.line_no),
            accountId: r.account_id,
            date: r.entry_date,
            description: r.description,
            direction: r.direction,
            amountMinor: r.amount_minor,
            effectMinor: ((r.direction === 'debit' ? amount : -amount) * sign).toString(),
            runningBalanceMinor: (BigInt(r.running_net) * sign).toString(),
            reversesEntryId: r.reverses_entry_id,
            reversedByEntryId: r.reversed_by,
            reversalReason: r.reversal_reason,
          };
        }),
        nextCursor:
          hasMore && last ? encodeCursor([last.entry_date, last.created_at, last.entry_id, Number(last.line_no)]) : null,
      };
    };
    return account.visibility === 'space' ? this.requestDb.forSpace(space.kind, read) : read();
  }

  /** Every line, oldest first, for export: the same set and the same running balance. */
  async allLines(userId: string, spaceId: string, accountId: string): Promise<DrillDown> {
    const pages: DrillLine[] = [];
    let cursor: string | undefined;
    let first: DrillDown | undefined;
    do {
      const page = await this.lines(userId, spaceId, accountId, { limit: 1000, cursor, order: 'oldest' });
      first ??= page;
      pages.push(...page.lines);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return { ...first!, lines: pages, nextCursor: null };
  }
}
