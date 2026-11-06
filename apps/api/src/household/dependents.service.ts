import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import { RequestDb } from '../db/request-db';
import { accounts, Dependent, dependentCategories, DependentRelationship, dependents, journalEntries, journalLines, User } from '../db/schema';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';

export interface DependentInput {
  name: string;
  relationship: DependentRelationship;
  note?: string;
  categoryAccountIds?: string[];
}

export interface DependentEdit {
  name?: string;
  relationship?: DependentRelationship;
  note?: string | null;
  /** Replaces the attributed categories. */
  categoryAccountIds?: string[];
}

export interface DependentView {
  id: string;
  name: string;
  relationship: DependentRelationship;
  note: string | null;
  archived: boolean;
  /** FR-078: the spending categories whose costs are theirs, with what each cost. */
  categories: { id: string; monthMinor: string; last12Minor: string }[];
  /** US-037: the true cost — this month, the last twelve months, and the month on average. */
  monthMinor: string;
  last12Minor: string;
  averageMinor: string;
}

export interface DependentsView {
  month: string;
  dependents: DependentView[];
}

/**
 * US-037 / FR-078: what a dependent really costs. A dependent holds a name, a relationship and the
 * spending categories attributed to them — no identity documents — and their cost is what the ledger
 * shows was spent in those categories, net of refunds.
 */
@Injectable()
export class DependentsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly requestDb: RequestDb,
    private readonly privacy: Privacy,
  ) {}

  async create(actor: User, spaceId: string, idempotencyKey: string, input: DependentInput): Promise<DependentView> {
    const space = await this.space(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db.select().from(dependents).where(and(eq(dependents.spaceId, spaceId), eq(dependents.idempotencyKey, idempotencyKey)));
    if (replay) return this.one(space, replay);
    const categories = await this.checkCategories(actor, spaceId, input.categoryAccountIds ?? []);
    try {
      const id = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(dependents)
          .values({
            spaceId,
            name: input.name,
            relationship: input.relationship,
            note: input.note ?? null,
            actorUserId: actor.id,
            idempotencyKey,
            createdAt: this.clock.now(),
          })
          .returning({ id: dependents.id });
        if (categories.length > 0) {
          await tx.insert(dependentCategories).values(categories.map((c) => ({ dependentId: row!.id, categoryAccountId: c, createdAt: this.clock.now() })));
        }
        return row!.id;
      });
      return this.one(space, await this.dependent(spaceId, id));
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db.select().from(dependents).where(and(eq(dependents.spaceId, spaceId), eq(dependents.idempotencyKey, idempotencyKey)));
      if (winner) return this.one(space, winner);
      throw this.taken();
    }
  }

  async edit(actor: User, spaceId: string, dependentId: string, input: DependentEdit): Promise<DependentView> {
    const space = await this.space(actor.id, spaceId, 'ledger.post');
    const dependent = await this.dependent(spaceId, dependentId);
    const categories = input.categoryAccountIds === undefined ? null : await this.checkCategories(actor, spaceId, input.categoryAccountIds, dependent.id);
    await this.db.transaction(async (tx) => {
      await tx
        .update(dependents)
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.relationship === undefined ? {} : { relationship: input.relationship }),
          ...(input.note === undefined ? {} : { note: input.note }),
        })
        .where(eq(dependents.id, dependent.id));
      if (categories) {
        await tx.delete(dependentCategories).where(eq(dependentCategories.dependentId, dependent.id));
        if (categories.length > 0) {
          await tx.insert(dependentCategories).values(categories.map((c) => ({ dependentId: dependent.id, categoryAccountId: c, createdAt: this.clock.now() })));
        }
      }
    });
    return this.one(space, await this.dependent(spaceId, dependentId));
  }

  /** No longer carried by the household; their history stays, and their categories are free again. */
  async setArchived(actor: User, spaceId: string, dependentId: string, archived: boolean): Promise<DependentView> {
    const space = await this.space(actor.id, spaceId, 'ledger.post');
    const dependent = await this.dependent(spaceId, dependentId);
    await this.db.transaction(async (tx) => {
      await tx.update(dependents).set({ archivedAt: archived ? (dependent.archivedAt ?? this.clock.now()) : null }).where(eq(dependents.id, dependent.id));
      if (archived) await tx.delete(dependentCategories).where(eq(dependentCategories.dependentId, dependent.id));
    });
    return this.one(space, await this.dependent(spaceId, dependentId));
  }

  async list(userId: string, spaceId: string, month?: string): Promise<DependentsView> {
    const space = await this.space(userId, spaceId, 'ledger.read');
    const m = month ?? this.today(space.timezone).slice(0, 7);
    const rows = await this.db.select().from(dependents).where(eq(dependents.spaceId, spaceId)).orderBy(asc(dependents.createdAt));
    const views = await this.views(space, rows, m);
    // Those still carried first.
    return { month: m, dependents: views.sort((a, b) => Number(a.archived) - Number(b.archived)) };
  }

  // ---------------------------------------------------------------------------------------------

  private async space(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind === 'business') {
      throw new AppError(HttpStatus.CONFLICT, 'not_for_business', 'Dependents belong to a person or a household.');
    }
    return space;
  }

  /** Expense categories of the space, not groups, each attributed to no other dependent. */
  private async checkCategories(actor: User, spaceId: string, ids: string[], exceptDependentId?: string): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const found = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), inArray(accounts.id, unique)));
    for (const id of unique) {
      const account = found.find((a) => a.id === id);
      if (!account) await this.privacy.accountNotFound(actor.id, spaceId, id, 'attribute', HttpStatus.BAD_REQUEST);
      if (account!.type !== 'expense' || account!.isGroup) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'not_expense_category', 'A dependent’s costs are spending categories.', { accountId: id });
      }
    }
    const taken = await this.db
      .select({ categoryAccountId: dependentCategories.categoryAccountId, dependentId: dependentCategories.dependentId, name: dependents.name })
      .from(dependentCategories)
      .innerJoin(dependents, eq(dependents.id, dependentCategories.dependentId))
      .where(inArray(dependentCategories.categoryAccountId, unique));
    const clash = taken.find((t) => t.dependentId !== exceptDependentId);
    if (clash) {
      throw new AppError(HttpStatus.CONFLICT, 'category_attributed', 'That category’s costs are already another dependent’s.', {
        accountId: clash.categoryAccountId,
        dependentName: clash.name,
      });
    }
    return unique;
  }

  private taken() {
    return new AppError(HttpStatus.CONFLICT, 'category_attributed', 'That category’s costs are already another dependent’s.');
  }

  private async dependent(spaceId: string, id: string): Promise<Dependent> {
    const [row] = await this.db.select().from(dependents).where(and(eq(dependents.id, id), eq(dependents.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'dependent_not_found', 'No dependent with this id in the space.');
    return row;
  }

  private async one(space: { kind: 'personal' | 'household' | 'business'; timezone: string }, row: Dependent): Promise<DependentView> {
    return (await this.views(space, [row], this.today(space.timezone).slice(0, 7)))[0]!;
  }

  private async views(space: { kind: 'personal' | 'household' | 'business' }, rows: Dependent[], month: string): Promise<DependentView[]> {
    if (rows.length === 0) return [];
    const links = await this.db
      .select()
      .from(dependentCategories)
      .where(
        inArray(
          dependentCategories.dependentId,
          rows.map((r) => r.id),
        ),
      );
    const categoryIds = links.map((l) => l.categoryAccountId);
    const from = addMonths(month, -11);
    const until = lastDay(month);
    // FR-072: in a household the cost is the household's figure — no member's private entries move it.
    const spent =
      categoryIds.length === 0
        ? []
        : await this.requestDb.forSpace(space.kind, () =>
            this.db
              .select({
                accountId: journalLines.accountId,
                month: sql<string>`to_char(${journalEntries.entryDate}, 'YYYY-MM')`,
                net: sql<string>`(coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'debit'), 0) - coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'credit'), 0))::text`,
              })
              .from(journalLines)
              .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
              .where(and(inArray(journalLines.accountId, categoryIds), gte(journalEntries.entryDate, `${from}-01`), lte(journalEntries.entryDate, until)))
              .groupBy(journalLines.accountId, sql`to_char(${journalEntries.entryDate}, 'YYYY-MM')`),
          );
    const of = (accountId: string, onlyMonth?: string) =>
      spent.filter((s) => s.accountId === accountId && (onlyMonth === undefined || s.month === onlyMonth)).reduce((sum, s) => sum + BigInt(s.net), 0n);
    return rows.map((r) => {
      const categories = links
        .filter((l) => l.dependentId === r.id)
        .map((l) => ({ id: l.categoryAccountId, monthMinor: of(l.categoryAccountId, month), last12Minor: of(l.categoryAccountId) }));
      const monthTotal = categories.reduce((s, c) => s + c.monthMinor, 0n);
      const yearTotal = categories.reduce((s, c) => s + c.last12Minor, 0n);
      return {
        id: r.id,
        name: r.name,
        relationship: r.relationship,
        note: r.note,
        archived: r.archivedAt !== null,
        categories: categories.map((c) => ({ id: c.id, monthMinor: c.monthMinor.toString(), last12Minor: c.last12Minor.toString() })),
        monthMinor: monthTotal.toString(),
        last12Minor: yearTotal.toString(),
        averageMinor: ((yearTotal + 6n) / 12n).toString(),
      };
    });
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}

function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function lastDay(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}
