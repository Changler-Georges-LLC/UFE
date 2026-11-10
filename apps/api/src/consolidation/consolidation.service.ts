import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { convertMinor, parseRate } from '@ufe/shared';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { AccountType, accounts, consolidationEliminationLines, consolidationEliminations, consolidationGroups, consolidationMembers, User } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';

export interface MemberInput {
  spaceId: string;
  rate: string;
  rateSource: string;
}

export interface GroupView {
  id: string;
  name: string;
  presentationCurrency: string;
  /** FR-290: every business with the rate it converts at and that rate's source. */
  members: { spaceId: string; name: string | null; functionalCurrency: string; rate: string; rateSource: string }[];
  eliminations: { id: string; description: string; effectiveOn: string; lines: { lineNo: number; entityId: string; accountId: string; direction: 'debit' | 'credit'; amountMinor: string }[] }[];
}

export interface ReportRow {
  /** The account's template key, or its name — how the same account is recognised across businesses. */
  key: string;
  templateKey: string | null;
  name: string | null;
  type: AccountType;
  /** AC-28.4: each business's part, in its own currency and converted. */
  byEntity: { entityId: string; localMinor: string; amountMinor: string }[];
  eliminationsMinor: string;
  /** Always the sum of the parts above — never a figure kept anywhere. */
  consolidatedMinor: string;
}

export interface ReportTotal {
  byEntity: { entityId: string; amountMinor: string }[];
  eliminationsMinor: string;
  consolidatedMinor: string;
}

export interface ConsolidationReport {
  group: GroupView;
  from: string;
  to: string;
  rows: ReportRow[];
  totals: Record<AccountType | 'result', ReportTotal>;
}

const TYPES: AccountType[] = ['asset', 'liability', 'equity', 'income', 'expense'];
const DEBIT_NORMAL = new Set<AccountType>(['asset', 'expense']);
const PERIOD_TYPES = new Set<AccountType>(['income', 'expense']);

/**
 * E28 / US-124 / FR-288–FR-290, AC-28.4, AC-28.5: several businesses seen as one without merging their
 * books. The report is worked out from each business's own ledger every time it is read — nothing
 * consolidated is stored (INV-37) — and every figure opens into each business's part and the
 * eliminations. Eliminations are report adjustments: none is ever written into a business's books.
 */
@Injectable()
export class ConsolidationService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async list(userId: string): Promise<GroupView[]> {
    const groups = await this.db.select().from(consolidationGroups).where(eq(consolidationGroups.ownerUserId, userId)).orderBy(asc(consolidationGroups.createdAt));
    return Promise.all(groups.map((g) => this.view(g.id)));
  }

  /** FR-288: a consolidation of businesses this person may read, each with its rate and rate source. */
  async create(actor: User, input: { name: string; presentationCurrency: string; members: MemberInput[] }): Promise<GroupView> {
    await this.checkMembers(actor.id, input.members);
    const id = await this.db.transaction(async (tx) => {
      const [g] = await tx
        .insert(consolidationGroups)
        .values({ ownerUserId: actor.id, name: input.name.trim(), presentationCurrency: input.presentationCurrency, createdAt: this.clock.now() })
        .returning({ id: consolidationGroups.id });
      await tx.insert(consolidationMembers).values(input.members.map((m) => ({ groupId: g!.id, entityId: m.spaceId, rate: m.rate, rateSource: m.rateSource.trim(), updatedAt: this.clock.now() })));
      return g!.id;
    });
    return this.view(id);
  }

  /** FR-290: a business's rate and its source, restated. */
  async setRate(actor: User, groupId: string, spaceId: string, input: { rate: string; rateSource: string }): Promise<GroupView> {
    await this.owned(actor.id, groupId);
    if (parseRate(input.rate) === null) throw new AppError(HttpStatus.BAD_REQUEST, 'rate_invalid', 'A rate is a positive decimal.');
    const [saved] = await this.db
      .update(consolidationMembers)
      .set({ rate: input.rate, rateSource: input.rateSource.trim(), updatedAt: this.clock.now() })
      .where(and(eq(consolidationMembers.groupId, groupId), eq(consolidationMembers.entityId, spaceId)))
      .returning({ id: consolidationMembers.groupId });
    if (!saved) throw new AppError(HttpStatus.NOT_FOUND, 'member_not_found', 'That business is not in this consolidation.');
    return this.view(groupId);
  }

  /**
   * FR-289: an intercompany elimination — balanced lines on the group's businesses' accounts, in the
   * presentation currency. Stored with the consolidation; no business's ledger is touched (AC-28.5).
   */
  async eliminate(
    actor: User,
    groupId: string,
    input: { description: string; effectiveOn: string; lines: { entityId: string; accountId: string; direction: 'debit' | 'credit'; amountMinor: string }[] },
  ): Promise<GroupView> {
    await this.owned(actor.id, groupId);
    const members = await this.db.select().from(consolidationMembers).where(eq(consolidationMembers.groupId, groupId));
    for (const m of members) await this.permitted(actor.id, m.entityId);
    const debit = input.lines.filter((l) => l.direction === 'debit').reduce((s, l) => s + BigInt(l.amountMinor), 0n);
    const credit = input.lines.filter((l) => l.direction === 'credit').reduce((s, l) => s + BigInt(l.amountMinor), 0n);
    if (debit !== credit) throw new AppError(HttpStatus.BAD_REQUEST, 'elimination_unbalanced', 'An elimination’s debits equal its credits.');
    const entities = new Set(input.lines.map((l) => l.entityId));
    if ([...entities].some((e) => !members.some((m) => m.entityId === e))) throw new AppError(HttpStatus.BAD_REQUEST, 'member_not_found', 'Every line is on a business in this consolidation.');
    if (entities.size < 2) throw new AppError(HttpStatus.BAD_REQUEST, 'elimination_not_intercompany', 'An elimination is between two of the group’s businesses.');
    const found = await this.db
      .select({ id: accounts.id, spaceId: accounts.spaceId, isGroup: accounts.isGroup })
      .from(accounts)
      .where(
        inArray(
          accounts.id,
          input.lines.map((l) => l.accountId),
        ),
      );
    for (const l of input.lines) {
      const a = found.find((f) => f.id === l.accountId);
      if (!a || a.spaceId !== l.entityId || a.isGroup) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Each line names an account of that business.', { accountId: l.accountId });
    }
    await this.db.transaction(async (tx) => {
      const [e] = await tx
        .insert(consolidationEliminations)
        .values({ groupId, description: input.description.trim(), effectiveOn: input.effectiveOn, actorUserId: actor.id, createdAt: this.clock.now() })
        .returning({ id: consolidationEliminations.id });
      await tx
        .insert(consolidationEliminationLines)
        .values(input.lines.map((l, i) => ({ eliminationId: e!.id, lineNo: i + 1, entityId: l.entityId, accountId: l.accountId, direction: l.direction, amountMinor: BigInt(l.amountMinor) })));
    });
    return this.view(groupId);
  }

  /**
   * FR-288, FR-290, AC-28.4: the whole, worked out now from each business's own ledger — positions as at
   * `to`, results from `from` to `to` — each line and total opening into its businesses and eliminations.
   */
  async report(userId: string, groupId: string, from: string, to: string): Promise<ConsolidationReport> {
    await this.owned(userId, groupId);
    const group = await this.view(groupId);
    // FR-288: over permitted spaces — a business the person can no longer read is refused by name, never silently left out.
    for (const m of group.members) await this.permitted(userId, m.spaceId);
    const rows = new Map<string, ReportRow>();
    const rowFor = (a: { templateKey: string | null; name: string | null; type: AccountType; code: string }) => {
      const key = a.templateKey ? `t:${a.templateKey}` : `n:${a.type}:${(a.name ?? a.code).trim().toLowerCase()}`;
      let r = rows.get(key);
      if (!r) {
        r = { key, templateKey: a.templateKey, name: a.templateKey ? null : (a.name ?? a.code), type: a.type, byEntity: [], eliminationsMinor: '0', consolidatedMinor: '0' };
        rows.set(key, r);
      }
      return r;
    };
    for (const m of group.members) {
      const balances = (
        await this.db.execute(sql`
          select a.id, a.type, a.template_key as "templateKey", a.name, a.code,
                 coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end), 0)::text as net
            from accounts a
            join journal_lines l on l.account_id = a.id
            join journal_entries e on e.id = l.entry_id
           where a.space_id = ${m.spaceId}
             and e.entry_date <= ${to}::date
             and (a.type not in ('income', 'expense') or e.entry_date >= ${from}::date)
           group by a.id
        `)
      ).rows as { id: string; type: AccountType; templateKey: string | null; name: string | null; code: string; net: string }[];
      for (const b of balances) {
        const local = DEBIT_NORMAL.has(b.type) ? BigInt(b.net) : -BigInt(b.net);
        if (local === 0n) continue;
        const r = rowFor(b);
        const existing = r.byEntity.find((x) => x.entityId === m.spaceId);
        const converted = convertMinor(local, m.rate);
        if (existing) {
          existing.localMinor = (BigInt(existing.localMinor) + local).toString();
          existing.amountMinor = (BigInt(existing.amountMinor) + converted).toString();
        } else r.byEntity.push({ entityId: m.spaceId, localMinor: local.toString(), amountMinor: converted.toString() });
      }
    }
    // FR-289: eliminations as report adjustments — in results when within the period, in positions when on or before its end.
    const elimAccounts = group.eliminations.flatMap((e) => e.lines.map((l) => l.accountId));
    const accountRows = elimAccounts.length ? await this.db.select().from(accounts).where(inArray(accounts.id, elimAccounts)) : [];
    for (const e of group.eliminations) {
      for (const l of e.lines) {
        const a = accountRows.find((x) => x.id === l.accountId);
        if (!a) continue;
        if (e.effectiveOn > to || (PERIOD_TYPES.has(a.type) && e.effectiveOn < from)) continue;
        const r = rowFor(a);
        const signed = (l.direction === 'debit') === DEBIT_NORMAL.has(a.type) ? BigInt(l.amountMinor) : -BigInt(l.amountMinor);
        r.eliminationsMinor = (BigInt(r.eliminationsMinor) + signed).toString();
      }
    }
    for (const r of rows.values()) {
      r.consolidatedMinor = (r.byEntity.reduce((s, x) => s + BigInt(x.amountMinor), 0n) + BigInt(r.eliminationsMinor)).toString();
    }
    const list = [...rows.values()].filter((r) => r.consolidatedMinor !== '0' || r.byEntity.length || r.eliminationsMinor !== '0').sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || a.key.localeCompare(b.key));
    const total = (pick: (r: ReportRow) => boolean, sign = 1n): ReportTotal => {
      const chosen = list.filter(pick);
      const byEntity = group.members.map((m) => ({
        entityId: m.spaceId,
        amountMinor: (chosen.reduce((s, r) => s + BigInt(r.byEntity.find((x) => x.entityId === m.spaceId)?.amountMinor ?? '0'), 0n) * sign).toString(),
      }));
      const elim = chosen.reduce((s, r) => s + BigInt(r.eliminationsMinor), 0n) * sign;
      return { byEntity, eliminationsMinor: elim.toString(), consolidatedMinor: (byEntity.reduce((s, x) => s + BigInt(x.amountMinor), 0n) + elim).toString() };
    };
    const totals = Object.fromEntries(TYPES.map((t) => [t, total((r) => r.type === t)])) as Record<AccountType, ReportTotal>;
    const income = totals.income;
    const expense = totals.expense;
    const result: ReportTotal = {
      byEntity: income.byEntity.map((x, i) => ({ entityId: x.entityId, amountMinor: (BigInt(x.amountMinor) - BigInt(expense.byEntity[i]!.amountMinor)).toString() })),
      eliminationsMinor: (BigInt(income.eliminationsMinor) - BigInt(expense.eliminationsMinor)).toString(),
      consolidatedMinor: (BigInt(income.consolidatedMinor) - BigInt(expense.consolidatedMinor)).toString(),
    };
    return { group, from, to, rows: list, totals: { ...totals, result } };
  }

  private async checkMembers(userId: string, members: MemberInput[]) {
    if (new Set(members.map((m) => m.spaceId)).size !== members.length || members.length < 2) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'members_required', 'A consolidation brings together two or more different businesses.');
    }
    for (const m of members) {
      await this.permitted(userId, m.spaceId);
      if (parseRate(m.rate) === null) throw new AppError(HttpStatus.BAD_REQUEST, 'rate_invalid', 'A rate is a positive decimal.', { spaceId: m.spaceId });
    }
  }

  /** FR-288: only a business this person may read the books of — never a personal or household space. */
  private async permitted(userId: string, spaceId: string) {
    try {
      const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
      if (space.kind !== 'business') throw new AppError(HttpStatus.BAD_REQUEST, 'business_only', 'Only businesses are consolidated.', { spaceId });
      return space;
    } catch (err) {
      if (err instanceof AppError && (err.getStatus() === HttpStatus.NOT_FOUND || err.getStatus() === HttpStatus.FORBIDDEN)) {
        throw new AppError(HttpStatus.FORBIDDEN, 'entity_not_permitted', 'You may not read the books of one of these businesses.', { spaceId });
      }
      throw err;
    }
  }

  private async owned(userId: string, groupId: string) {
    const [g] = await this.db
      .select()
      .from(consolidationGroups)
      .where(and(eq(consolidationGroups.id, groupId), eq(consolidationGroups.ownerUserId, userId)));
    if (!g) throw new AppError(HttpStatus.NOT_FOUND, 'consolidation_not_found', 'No such consolidation of yours.');
    return g;
  }

  private async view(groupId: string): Promise<GroupView> {
    const [g] = await this.db.select().from(consolidationGroups).where(eq(consolidationGroups.id, groupId));
    const members = (
      await this.db.execute(sql`
        select m.entity_id as "spaceId", s.name, s.functional_currency as "functionalCurrency", m.rate, m.rate_source as "rateSource"
          from consolidation_members m join spaces s on s.id = m.entity_id
         where m.group_id = ${groupId} order by s.name
      `)
    ).rows as GroupView['members'];
    const elims = await this.db.select().from(consolidationEliminations).where(eq(consolidationEliminations.groupId, groupId)).orderBy(desc(consolidationEliminations.effectiveOn), desc(consolidationEliminations.createdAt));
    const lines = elims.length
      ? await this.db
          .select()
          .from(consolidationEliminationLines)
          .where(
            inArray(
              consolidationEliminationLines.eliminationId,
              elims.map((e) => e.id),
            ),
          )
          .orderBy(asc(consolidationEliminationLines.lineNo))
      : [];
    return {
      id: g!.id,
      name: g!.name,
      presentationCurrency: g!.presentationCurrency,
      members,
      eliminations: elims.map((e) => ({
        id: e.id,
        description: e.description,
        effectiveOn: e.effectiveOn,
        lines: lines.filter((l) => l.eliminationId === e.id).map((l) => ({ lineNo: l.lineNo, entityId: l.entityId, accountId: l.accountId, direction: l.direction, amountMinor: l.amountMinor.toString() })),
      })),
    };
  }
}
