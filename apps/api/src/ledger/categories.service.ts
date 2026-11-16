import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Account, accounts, budgets, expectedIncome, incomeRules, journalLines, User } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { AccountsService } from './accounts.service';
import { REQUIRED_CATEGORY_KEYS } from './chart-templates';
import { dbRefusal } from './ledger.service';
import { initialVisibility } from './chart';

export type CategoryType = 'expense' | 'income';

const isForeignKeyViolation = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string } };
  return (e?.cause?.code ?? e?.code) === '23503';
};

/**
 * DEV-027 / FR-045. Categories start from the Dominican template and can then be added, renamed,
 * merged and archived — but a category that holds entries is never deleted (AC-04.5): it is
 * archived instead, and its history stays as it was posted.
 */
@Injectable()
export class CategoriesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly accountsService: AccountsService,
  ) {}

  /** A category of your own, under the chart's income or expense group. */
  async create(actor: User, spaceId: string, creationKey: string, input: { type: CategoryType; name: string }): Promise<Account> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.accounts');
    const [replay] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), eq(accounts.creationKey, creationKey)));
    if (replay) return replay;
    await this.assertNameFree(spaceId, input.type, input.name);
    const [group] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), eq(accounts.templateKey, `group_${input.type}`)));
    if (!group) throw new Error(`space ${spaceId} chart has no ${input.type} group`);
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(accounts)
        .values({
          spaceId,
          parentId: group.id,
          code: await this.accountsService.nextCode(tx, spaceId, input.type === 'income' ? '4' : '5'),
          type: input.type,
          name: input.name,
          visibility: initialVisibility(space.kind, null),
          ownerUserId: actor.id,
          creationKey,
          currency: space.functionalCurrency,
          createdAt: this.clock.now(),
        })
        .returning();
      return row!;
    });
  }

  /** A new name; `null` on a template category brings back its translated name. */
  async rename(actor: User, spaceId: string, accountId: string, name: string | null): Promise<Account> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.accounts');
    const category = await this.category(spaceId, accountId);
    if (name === null && !category.templateKey) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'name_required', 'A category of your own needs a name.');
    }
    if (name !== null) await this.assertNameFree(spaceId, category.type as CategoryType, name, category.id);
    const [row] = await this.db.update(accounts).set({ name }).where(eq(accounts.id, accountId)).returning();
    return row!;
  }

  /**
   * Folds one category into another. Posted lines cannot move (entries are immutable), so the source
   * is archived and marked as merged; totals by category, budgets and drill-downs count it as the
   * target from then on. Its budgets join the target's, and recurring income that named it now
   * names the target, so nothing future posts to an archived account.
   */
  async merge(actor: User, spaceId: string, sourceId: string, targetId: string): Promise<{ source: Account; target: Account }> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.accounts');
    if (sourceId === targetId) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'merge_into_itself', 'A category cannot be merged into itself.');
    }
    const source = await this.category(spaceId, sourceId);
    const target = await this.category(spaceId, targetId);
    if (source.templateKey && REQUIRED_CATEGORY_KEYS.has(source.templateKey)) {
      throw new AppError(HttpStatus.CONFLICT, 'category_required', 'UFE posts to this category on its own; it can be renamed, not merged away.');
    }
    if (source.mergedIntoId) {
      throw new AppError(HttpStatus.CONFLICT, 'account_merged', 'This category was already merged into another.');
    }
    if (source.type !== target.type) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'merge_type_mismatch', 'Spending merges into spending, income into income.');
    }
    if (target.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_postable', 'Merge into a category that is still in use.');
    }
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      // Budgets are plans: each month's source budget is added to the target's for that month.
      await tx.execute(sql`
        insert into budgets (space_id, category_account_id, month, amount_minor, rollover, actor_user_id, created_at, updated_at)
        select space_id, ${targetId}, month, amount_minor, rollover, ${actor.id}, ${now}, ${now}
          from budgets where space_id = ${spaceId} and category_account_id = ${sourceId}
        on conflict (space_id, category_account_id, month)
        do update set amount_minor = budgets.amount_minor + excluded.amount_minor, updated_at = excluded.updated_at
      `);
      await tx.delete(budgets).where(and(eq(budgets.spaceId, spaceId), eq(budgets.categoryAccountId, sourceId)));
      await tx.update(incomeRules).set({ categoryAccountId: targetId }).where(eq(incomeRules.categoryAccountId, sourceId));
      await tx
        .update(expectedIncome)
        .set({ categoryAccountId: targetId })
        .where(and(eq(expectedIncome.categoryAccountId, sourceId), eq(expectedIncome.state, 'expected')));
      await tx
        .update(accounts)
        .set({ archivedAt: source.archivedAt ?? now, mergedIntoId: targetId })
        .where(eq(accounts.id, sourceId));
    });
    const [after] = await this.db.select().from(accounts).where(eq(accounts.id, sourceId));
    return { source: after!, target };
  }

  /**
   * AC-04.5: only a category of your own that nothing refers to can be deleted. One that holds
   * entries is refused with archiving offered instead; template categories are archived, not deleted.
   */
  async remove(actor: User, spaceId: string, accountId: string): Promise<void> {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.accounts');
    const category = await this.category(spaceId, accountId);
    const [{ count }] = (await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(journalLines)
      .where(eq(journalLines.accountId, accountId))) as [{ count: number }];
    if (count > 0) {
      throw new AppError(HttpStatus.CONFLICT, 'category_has_entries', 'This category holds entries; archive it instead.', {
        entryLines: count,
        offer: 'archive',
      });
    }
    if (category.templateKey) {
      throw new AppError(HttpStatus.CONFLICT, 'category_from_template', 'Categories from the starting chart are archived, not deleted.', {
        offer: 'archive',
      });
    }
    try {
      await this.db.delete(accounts).where(eq(accounts.id, accountId));
    } catch (err) {
      // A budget, a rule or a merged category still points at it.
      if (isForeignKeyViolation(err)) {
        throw new AppError(HttpStatus.CONFLICT, 'category_in_use', 'Something still refers to this category; archive it instead.', {
          offer: 'archive',
        });
      }
      throw dbRefusal(err) ?? err;
    }
  }

  private async category(spaceId: string, accountId: string): Promise<Account> {
    const [row] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, accountId), eq(accounts.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'account_not_found', 'No account with this id in the space.');
    if ((row.type !== 'expense' && row.type !== 'income') || row.isGroup) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'not_a_category', 'Only spending and income categories are managed here.');
    }
    return row;
  }

  /** Two live categories of one kind should not share a name; template names are translated, so only own names are compared. */
  private async assertNameFree(spaceId: string, type: CategoryType, name: string, except?: string): Promise<void> {
    const rows = await this.db
      .select({ id: accounts.id, name: accounts.name, archivedAt: accounts.archivedAt })
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), eq(accounts.type, type)));
    const wanted = name.trim().toLocaleLowerCase('es');
    if (rows.some((r) => r.id !== except && !r.archivedAt && r.name?.trim().toLocaleLowerCase('es') === wanted)) {
      throw new AppError(HttpStatus.CONFLICT, 'category_name_taken', 'Another category already has this name.');
    }
  }
}
