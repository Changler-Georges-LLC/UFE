import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { PeriodClose, periodCloses, User } from '../db/schema';
import { can } from '../authz/permissions';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { RolloverService } from './rollover.service';
import { ENV, Env } from '../config/env';
import { reconcileEcf } from '../ecf/reconcile';

export type CheckKey = 'drafts' | 'reconciled' | 'variances' | 'controls' | 'ecf' | 'statements';

/** AC-10.2: each blocker is named, with what it is about, so the owner knows where to go. */
export type Blocker =
  | { kind: 'month_not_ended'; month: string }
  | { kind: 'previous_month_open'; month: string }
  | { kind: 'month_already_closed'; month: string }
  | { kind: 'account_not_reconciled'; accountId: string; accountName: string | null; templateKey: string | null }
  | { kind: 'cash_not_counted'; accountId: string; accountName: string | null; templateKey: string | null }
  | { kind: 'variance_unresolved'; reconciliationId: string; accountId: string; periodEnd: string; varianceMinor: string }
  | { kind: 'control_mismatch'; control: string; ledgerMinor: string; openItemsMinor: string }
  | { kind: 'control_incident'; control: string }
  /** AC-19.7, INV-23: an accepted e-CF whose sale's posted revenue does not match it. */
  | { kind: 'ecf_unreconciled'; documentId: string; encf: string; documentMinor: string; postedMinor: string; varianceMinor: string };

/** FR-206: surfaced at close without blocking it — a sale carrying an e-NCF with no accepted e-CF behind it. */
export interface CloseNotice {
  kind: 'sale_without_ecf';
  saleId: string;
  reference: string;
  soldOn: string;
  totalMinor: string;
  /** The state of its latest e-CF, or null when none was issued. */
  ecfState: string | null;
}

export interface CloseCheck {
  key: CheckKey;
  ok: boolean;
  blockers: Blocker[];
}

export interface CloseView {
  id: string;
  month: string;
  periodStart: string;
  periodEnd: string;
  statementsHash: string;
  closedAt: string;
  closedByUserId: string;
  reopenedAt: string | null;
  reopenReason: string | null;
}

export interface CloseChecklist {
  month: string;
  periodStart: string;
  periodEnd: string;
  /** Blockers about the month itself — not ended, out of order, already closed. */
  sequence: Blocker[];
  checks: CloseCheck[];
  notices: CloseNotice[];
  canClose: boolean;
  close: CloseView | null;
  /** Earlier closes of this month that were reopened, each with its reason and its untouched snapshot. */
  reopened: CloseView[];
  /** What the reader's role allows here. */
  permissions: { close: boolean; reopen: boolean };
}

export interface StatementLine {
  code: string;
  name: string | null;
  templateKey: string | null;
  amountMinor: string;
}

export interface Statements {
  space: { id: string; name: string | null; functionalCurrency: string };
  month: string;
  periodStart: string;
  periodEnd: string;
  balanceSheet: {
    assets: StatementLine[];
    liabilities: StatementLine[];
    equity: StatementLine[];
    totals: { assetsMinor: string; liabilitiesMinor: string; equityMinor: string; retainedMinor: string };
  };
  incomeStatement: {
    income: StatementLine[];
    expenses: StatementLine[];
    incomeMinor: string;
    expensesMinor: string;
    resultMinor: string;
  };
}

/**
 * US-056 / FR-111, AC-10.5: what changed after a close, never folded into its snapshot. A correction
 * is a reversal in the open period of an entry from the closed month, and names that entry; an entry
 * dated inside the month after the snapshot was taken can only have been posted while it was reopened.
 */
export interface ChangeView {
  entryId: string;
  kind: 'correction' | 'posted_while_reopened';
  entryDate: string;
  recordedAt: string;
  description: string;
  amountMinor: string;
  reversalReason: string | null;
  reversalNote: string | null;
  original: { entryId: string; entryDate: string; description: string } | null;
}

export interface StatementsView {
  /** AC-10.9: a month not closed still gets its statements, labelled as such — never refused. */
  label: 'closed' | 'unclosed';
  statements: Statements;
  /** The snapshot's hash when closed: the bytes a third party can check. */
  statementsHash: string | null;
  closedAt: string | null;
  /** AC-10.5: beside the unchanged snapshot, every change made since it was taken. */
  changedSinceClose: ChangeView[];
}

const monthRe = /^\d{4}-(0[1-9]|1[0-2])$/;
const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const nextOf = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};
const closeView = (c: PeriodClose): CloseView => ({
  id: c.id,
  month: c.month,
  periodStart: c.periodStart,
  periodEnd: c.periodEnd,
  statementsHash: c.statementsHash,
  closedAt: c.closedAt.toISOString(),
  closedByUserId: c.closedByUserId,
  reopenedAt: c.reopenedAt?.toISOString() ?? null,
  reopenReason: c.reopenReason,
});
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * US-054 / FR-108, FR-109, AC-10.2, AC-10.3, AC-10.9: closing a business month. The checklist names
 * every blocker; a close snapshots the statements as canonical JSON with their hash and locks every
 * day through the month's end, so no entry can post into it (the database refuses, UF014).
 */
@Injectable()
export class CloseService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly rollover: RolloverService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async closes(userId: string, spaceId: string): Promise<CloseView[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(periodCloses).where(eq(periodCloses.spaceId, spaceId)).orderBy(desc(periodCloses.month), desc(periodCloses.closedAt));
    return rows.map(closeView);
  }

  async checklist(userId: string, spaceId: string, month?: string): Promise<CloseChecklist> {
    const space = await this.business(userId, spaceId, 'ledger.read');
    const today = this.today(space.timezone);
    const m = month ?? this.lastCompleteMonth(today);
    if (!monthRe.test(m)) throw new AppError(HttpStatus.BAD_REQUEST, 'month_invalid', 'A month is written YYYY-MM.');
    const start = `${m}-01`;
    const end = lastDay(m);

    const open = await this.openCloses(spaceId);
    const existing = open.find((c) => c.month === m) ?? null;
    const latest = open[0] ?? null;
    const sequence: Blocker[] = [];
    if (end >= today) sequence.push({ kind: 'month_not_ended', month: m });
    if (existing) sequence.push({ kind: 'month_already_closed', month: m });
    else if (latest && m < latest.month) sequence.push({ kind: 'month_already_closed', month: m });
    else if (latest && m > nextOf(latest.month)) sequence.push({ kind: 'previous_month_open', month: nextOf(latest.month) });

    const checks = await this.checks(spaceId, start, end);
    const reopened = await this.db
      .select()
      .from(periodCloses)
      .where(and(eq(periodCloses.spaceId, spaceId), eq(periodCloses.month, m), isNotNull(periodCloses.reopenedAt)))
      .orderBy(desc(periodCloses.closedAt));
    return {
      month: m,
      periodStart: start,
      periodEnd: end,
      sequence,
      checks,
      notices: await this.notices(spaceId, start, end),
      canClose: sequence.length === 0 && checks.every((c) => c.ok),
      close: existing ? closeView(existing) : null,
      reopened: reopened.map(closeView),
      // Only the latest close in force can be reopened: undoing an earlier one would leave later months locked on top of it.
      permissions: { close: can(space.role, 'period.close'), reopen: can(space.role, 'period.reopen') && !!existing && latest?.id === existing.id },
    };
  }

  async close(actor: User, spaceId: string, idempotencyKey: string, month: string): Promise<CloseView> {
    await this.business(actor.id, spaceId, 'period.close');
    const [replay] = await this.db.select().from(periodCloses).where(and(eq(periodCloses.spaceId, spaceId), eq(periodCloses.idempotencyKey, idempotencyKey)));
    if (replay) return closeView(replay);
    const list = await this.checklist(actor.id, spaceId, month);
    if (!list.canClose) {
      throw new AppError(HttpStatus.CONFLICT, 'close_blocked', 'The month cannot close yet; each blocker is named.', {
        blockers: [...list.sequence, ...list.checks.flatMap((c) => c.blockers)],
      });
    }
    const statements = JSON.stringify(await this.build(actor.id, spaceId, list.month));
    try {
      const [row] = await this.db
        .insert(periodCloses)
        .values({
          spaceId,
          month: list.month,
          periodStart: list.periodStart,
          periodEnd: list.periodEnd,
          statements,
          statementsHash: hashOf(statements),
          closedByUserId: actor.id,
          closedAt: this.clock.now(),
          idempotencyKey,
        })
        .returning();
      return closeView(row!);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db.select().from(periodCloses).where(and(eq(periodCloses.spaceId, spaceId), eq(periodCloses.idempotencyKey, idempotencyKey)));
      if (winner) return closeView(winner);
      throw new AppError(HttpStatus.CONFLICT, 'month_already_closed', 'This month is already closed.');
    }
  }

  /**
   * US-055 / FR-110, AC-10.4: reopening needs the owner's permission and a reason. The close stays
   * as history with its snapshot untouched, byte for byte; the month unlocks, and a later close
   * takes a new snapshot of its own.
   */
  async reopen(actor: User, spaceId: string, closeId: string, reason: string): Promise<CloseView> {
    await this.business(actor.id, spaceId, 'period.reopen');
    const [row] = await this.db.select().from(periodCloses).where(and(eq(periodCloses.id, closeId), eq(periodCloses.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'close_not_found', 'No close with this id in the business.');
    if (row.reopenedAt) throw new AppError(HttpStatus.CONFLICT, 'close_already_reopened', 'This close was already reopened.');
    const latest = (await this.openCloses(spaceId))[0];
    if (latest && latest.id !== row.id) {
      throw new AppError(HttpStatus.CONFLICT, 'later_month_closed', 'A later month is closed; reopen it first.', { month: latest.month });
    }
    const [saved] = await this.db
      .update(periodCloses)
      .set({ reopenedAt: this.clock.now(), reopenedByUserId: actor.id, reopenReason: reason })
      .where(and(eq(periodCloses.id, row.id), isNull(periodCloses.reopenedAt)))
      .returning();
    if (!saved) throw new AppError(HttpStatus.CONFLICT, 'close_already_reopened', 'This close was already reopened.');
    return closeView(saved);
  }

  /** The closed snapshot, byte for byte; or, for a month not closed, the statements as they stand now. */
  async statements(userId: string, spaceId: string, month: string): Promise<StatementsView> {
    await this.business(userId, spaceId, 'ledger.read');
    if (!monthRe.test(month)) throw new AppError(HttpStatus.BAD_REQUEST, 'month_invalid', 'A month is written YYYY-MM.');
    const [closed] = await this.db
      .select()
      .from(periodCloses)
      .where(and(eq(periodCloses.spaceId, spaceId), eq(periodCloses.month, month), isNull(periodCloses.reopenedAt)));
    if (closed) {
      return {
        label: 'closed',
        statements: JSON.parse(closed.statements) as Statements,
        statementsHash: closed.statementsHash,
        closedAt: closed.closedAt.toISOString(),
        changedSinceClose: await this.changesOf(closed),
      };
    }
    return { label: 'unclosed', statements: await this.build(userId, spaceId, month), statementsHash: null, closedAt: null, changedSinceClose: [] };
  }

  /** US-056: what changed since a close — in force or reopened — each change naming what it corrects. */
  async changes(userId: string, spaceId: string, closeId: string): Promise<ChangeView[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const [row] = await this.db.select().from(periodCloses).where(and(eq(periodCloses.id, closeId), eq(periodCloses.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'close_not_found', 'No close with this id in the business.');
    return this.changesOf(row);
  }

  private async changesOf(close: PeriodClose): Promise<ChangeView[]> {
    const rows = await this.db.execute(sql`
      select e.id, e.entry_date::text as entry_date, e.created_at, e.description, e.reversal_reason, e.reversal_note,
             o.id as original_id, o.entry_date::text as original_date, o.description as original_description,
             (select coalesce(sum(l.amount_minor), 0) from journal_lines l where l.entry_id = e.id and l.direction = 'debit')::text as amount,
             e.entry_date <= ${close.periodEnd} as inside
        from journal_entries e
        left join journal_entries o on o.id = e.reverses_entry_id
       where e.space_id = ${close.spaceId} and e.created_at > ${close.closedAt}
         and ((e.entry_date >= ${close.periodStart} and e.entry_date <= ${close.periodEnd})
              or (o.entry_date >= ${close.periodStart} and o.entry_date <= ${close.periodEnd}))
       order by e.created_at, e.id
    `).then(
      (r) =>
        r.rows as {
          id: string;
          entry_date: string;
          created_at: Date | string;
          description: string;
          reversal_reason: string | null;
          reversal_note: string | null;
          original_id: string | null;
          original_date: string | null;
          original_description: string | null;
          amount: string;
          inside: boolean;
        }[],
    );
    return rows.map((r) => ({
      entryId: r.id,
      kind: r.inside ? 'posted_while_reopened' : 'correction',
      entryDate: r.entry_date,
      recordedAt: new Date(r.created_at).toISOString(),
      description: r.description,
      amountMinor: r.amount,
      reversalReason: r.reversal_reason,
      reversalNote: r.reversal_note,
      original: r.original_id ? { entryId: r.original_id, entryDate: r.original_date!, description: r.original_description! } : null,
    }));
  }

  /** The snapshot exactly as stored, for a byte-for-byte check or an export. */
  async snapshot(userId: string, spaceId: string, closeId: string): Promise<{ statements: string; statementsHash: string }> {
    await this.business(userId, spaceId, 'ledger.read');
    const [row] = await this.db.select().from(periodCloses).where(and(eq(periodCloses.id, closeId), eq(periodCloses.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'close_not_found', 'No close with this id in the business.');
    return { statements: row.statements, statementsHash: row.statementsHash };
  }

  private async checks(spaceId: string, start: string, end: string): Promise<CloseCheck[]> {
    // FR-108: every money account that moved by the month's end has been reconciled for it —
    // a bank or savings account against its statement, cash by a count.
    const accounts = await this.db.execute(sql`
      select a.id, a.name, a.template_key, a.money_kind,
             exists (select 1 from journal_lines l join journal_entries e on e.id = l.entry_id
                      where l.account_id = a.id and e.entry_date <= ${end}) as active,
             exists (select 1 from reconciliations r
                      where r.account_id = a.id and r.period_end >= ${start} and r.period_end <= ${end}) as reconciled,
             exists (select 1 from cash_counts c
                      where c.account_id = a.id and c.count_date >= ${start} and c.count_date <= ${end}) as counted
        from accounts a
       where a.space_id = ${spaceId} and a.is_group = false and a.archived_at is null
         and a.money_kind in ('bank', 'savings', 'cash')
       order by a.code
    `).then((r) => r.rows as { id: string; name: string | null; template_key: string | null; money_kind: string; active: boolean; reconciled: boolean; counted: boolean }[]);
    const reconciled: Blocker[] = accounts
      .filter((a) => a.active && (a.money_kind === 'cash' ? !a.counted : !a.reconciled))
      .map((a) => ({ kind: a.money_kind === 'cash' ? 'cash_not_counted' : 'account_not_reconciled', accountId: a.id, accountName: a.name, templateKey: a.template_key }) as Blocker);

    // FR-103 / AC-09.5: a reconciliation whose variance is neither resolved nor carried with a reason.
    // The books are compared again now: one that balanced when saved, but whose month changed since,
    // blocks too — and so does a carried variance that is no longer the amount that was carried.
    const unresolved = await this.db.execute(sql`
      select * from (
        select r.id, r.account_id, r.period_end::text, r.state, r.variance_minor as carried,
               (r.statement_closing_minor - coalesce((
                  select sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end)
                    from journal_lines l join journal_entries e on e.id = l.entry_id
                   where l.account_id = r.account_id and e.entry_date <= r.period_end), 0)) as live
          from reconciliations r
         where r.space_id = ${spaceId} and r.period_end <= ${end}
      ) x
       where x.state = 'unresolved' or (x.live <> 0 and not (x.state = 'carried' and x.live = x.carried))
       order by x.period_end
    `).then((r) => (r.rows as { id: string; account_id: string; period_end: string; live: string }[]).map((x) => ({ ...x, variance_minor: String(x.live) })));
    const variances: Blocker[] = unresolved.map((r) => ({ kind: 'variance_unresolved', reconciliationId: r.id, accountId: r.account_id, periodEnd: r.period_end, varianceMinor: r.variance_minor }));

    // US-046: the control accounts agree with their open items, and no incident is still open.
    const figures = await this.db.execute(sql`select control, ledger_minor::text, open_items_minor::text from ufe_control_figures(${spaceId}::uuid)`).then(
      (r) => r.rows as { control: string; ledger_minor: string; open_items_minor: string }[],
    );
    const incidents = await this.db.execute(sql`select control from control_incidents where space_id = ${spaceId} and resolved_at is null`).then((r) => r.rows as { control: string }[]);
    const controls: Blocker[] = [
      ...figures.filter((f) => f.ledger_minor !== f.open_items_minor).map((f) => ({ kind: 'control_mismatch', control: f.control, ledgerMinor: f.ledger_minor, openItemsMinor: f.open_items_minor }) as Blocker),
      ...incidents.map((i) => ({ kind: 'control_incident', control: i.control }) as Blocker),
    ];

    // US-096 / FR-205: every accepted e-CF issued by the month's end matches its sale's posted revenue.
    const ecf: Blocker[] = (await reconcileEcf(this.db, spaceId, BigInt(this.env.ECF_RECONCILIATION_TOLERANCE_MINOR), end))
      .filter((r) => !r.matched)
      .map((r) => ({ kind: 'ecf_unreconciled', documentId: r.documentId, encf: r.encf, documentMinor: r.documentMinor, postedMinor: r.postedMinor, varianceMinor: r.varianceMinor }));

    return [
      // UFE has no draft entries: every entry posts whole or not at all. The check stays, so the list is the spec's.
      { key: 'drafts', ok: true, blockers: [] },
      { key: 'reconciled', ok: reconciled.length === 0, blockers: reconciled },
      { key: 'variances', ok: variances.length === 0, blockers: variances },
      { key: 'controls', ok: controls.length === 0, blockers: controls },
      { key: 'ecf', ok: ecf.length === 0, blockers: ecf },
      // Produced by the close itself, and snapshotted with it.
      { key: 'statements', ok: true, blockers: [] },
    ];
  }

  /** FR-206: the month's sales carrying an e-NCF that have no accepted e-CF — named, for the owner to see to. */
  private async notices(spaceId: string, start: string, end: string): Promise<CloseNotice[]> {
    const rows = await this.db.execute(sql`
      select s.id, s.reference, s.sold_on::text, s.total_minor::text,
             (select t.to_state from ecf_documents d join ecf_transitions t on t.document_id = d.id
               where d.sale_id = s.id and d.corrects_id is null order by d.generation desc, t.seq desc limit 1) as state
        from sales s
       where s.space_id = ${spaceId} and s.state <> 'cancelled' and s.sold_on >= ${start} and s.sold_on <= ${end}
         and s.reference ~ '^E(31|32|44|45|46)[0-9]{10}$'
       order by s.sold_on, s.reference
    `);
    return (rows.rows as { id: string; reference: string; sold_on: string; total_minor: string; state: string | null }[])
      .filter((r) => r.state !== 'accepted')
      .map((r) => ({ kind: 'sale_without_ecf', saleId: r.id, reference: r.reference, soldOn: r.sold_on, totalMinor: r.total_minor, ecfState: r.state }));
  }

  /** The balance sheet at the month's end and the month's income statement, every figure from entries. */
  private async build(userId: string, spaceId: string, month: string): Promise<Statements> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const r = await this.rollover.rollover(userId, spaceId, month);
    const pl = await this.db.execute(sql`
      select a.code, a.name, a.template_key, a.type,
             coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end), 0)::text as net
        from accounts a
        join journal_lines l on l.account_id = a.id
        join journal_entries e on e.id = l.entry_id
       where a.space_id = ${spaceId} and a.type in ('income', 'expense')
         and e.entry_date >= ${`${month}-01`} and e.entry_date <= ${r.closingOn}
       group by a.id
      having sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end) <> 0
       order by a.code
    `).then((x) => x.rows as { code: string; name: string | null; template_key: string | null; type: string; net: string }[]);
    const line = (a: { code: string; name: string | null; templateKey: string | null }, amount: bigint): StatementLine => ({ code: a.code, name: a.name, templateKey: a.templateKey, amountMinor: amount.toString() });
    const income = pl.filter((a) => a.type === 'income').map((a) => line({ code: a.code, name: a.name, templateKey: a.template_key }, -BigInt(a.net)));
    const expenses = pl.filter((a) => a.type === 'expense').map((a) => line({ code: a.code, name: a.name, templateKey: a.template_key }, BigInt(a.net)));
    const sum = (xs: StatementLine[]) => xs.reduce((s, x) => s + BigInt(x.amountMinor), 0n);
    const closing = r.accounts.filter((a) => a.closingMinor !== '0');
    const assets = closing.filter((a) => a.type === 'asset').map((a) => line(a, BigInt(a.closingMinor)));
    const liabilities = closing.filter((a) => a.type === 'liability').map((a) => line(a, BigInt(a.closingMinor)));
    const equity = closing.filter((a) => a.type === 'equity').map((a) => line(a, BigInt(a.closingMinor)));
    const incomeMinor = sum(income);
    const expensesMinor = sum(expenses);
    return {
      space: { id: space.id, name: space.name, functionalCurrency: space.functionalCurrency },
      month,
      periodStart: `${month}-01`,
      // The last day counted: the month's end once it is over, today while it still runs.
      periodEnd: r.closingOn,
      balanceSheet: {
        assets,
        liabilities,
        equity,
        totals: {
          assetsMinor: sum(assets).toString(),
          liabilitiesMinor: sum(liabilities).toString(),
          equityMinor: sum(equity).toString(),
          // What all income less spending to date adds to the owner's side, so the sheet balances.
          retainedMinor: (sum(assets) - sum(liabilities) - sum(equity)).toString(),
        },
      },
      incomeStatement: { income, expenses, incomeMinor: incomeMinor.toString(), expensesMinor: expensesMinor.toString(), resultMinor: (incomeMinor - expensesMinor).toString() },
    };
  }

  private async openCloses(spaceId: string): Promise<PeriodClose[]> {
    return this.db.select().from(periodCloses).where(and(eq(periodCloses.spaceId, spaceId), isNull(periodCloses.reopenedAt))).orderBy(desc(periodCloses.month));
  }

  private lastCompleteMonth(today: string): string {
    const [y, m] = today.slice(0, 7).split('-').map(Number) as [number, number];
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  }

  private async business(userId: string, spaceId: string, action: 'ledger.read' | 'period.close' | 'period.reopen') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Closing a period belongs to a business.');
    return space;
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}
