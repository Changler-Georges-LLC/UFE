import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { DEFAULT_VALUATION_METHOD, type ValuationMethod } from '@ufe/shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, Item, itemClasses, items, journalEntries, journalLines, stockMovements, User, valuationMethods } from '../db/schema';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { fifoValue, flowsOf, lockItems, onHand } from './stock';

/** What a method would make of a class's stock today — the consequence, shown before anything is chosen. */
export interface MethodConsequence {
  method: ValuationMethod;
  valueMinor: string;
  /** What adopting it would post now: its value less what the books carry. */
  effectMinor: string;
}

export interface ClassView {
  /** Null: the items with no class. */
  id: string | null;
  name: string | null;
  method: ValuationMethod;
  /** Null until a method is chosen for it: the default applies. */
  current: { version: number; decidedOn: string; reviewerName: string } | null;
  itemCount: number;
  /** FR-282: what the books carry this class's stock at, by its method, and the date of the newest cost behind it. */
  bookMinor: string;
  costsAsOf: string | null;
  consequences: MethodConsequence[];
  history: { version: number; method: ValuationMethod; decidedOn: string; reviewerName: string; reason: string | null; effectMinor: string; entryId: string | null }[];
}

export interface ValuationView {
  classes: ClassView[];
}

/**
 * E28 / US-122 / FR-281–FR-283: a valuation method per class of items, decided on a date with a named
 * reviewer. Its consequence is shown before it is chosen; adopting it moves today's stock value to the
 * new method's in one entry, dated today and labelled — the past is never restated (FR-283).
 */
@Injectable()
export class ValuationService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async view(userId: string, spaceId: string): Promise<ValuationView> {
    await this.business(userId, spaceId, 'ledger.read');
    const classes = await this.db.select().from(itemClasses).where(eq(itemClasses.spaceId, spaceId)).orderBy(asc(itemClasses.name));
    const all = await this.db.select().from(items).where(and(eq(items.spaceId, spaceId), eq(items.kind, 'tracked')));
    const versions = await this.db.select().from(valuationMethods).where(eq(valuationMethods.spaceId, spaceId)).orderBy(asc(valuationMethods.version));
    const groups: { id: string | null; name: string | null }[] = [...(all.some((i) => !i.classId) || classes.length === 0 ? [{ id: null, name: null }] : []), ...classes];
    const out: ClassView[] = [];
    for (const g of groups) {
      const mine = all.filter((i) => i.classId === g.id);
      const history = versions.filter((v) => v.classId === g.id);
      const latest = history.at(-1);
      const method = latest?.method ?? DEFAULT_VALUATION_METHOD;
      const { book, fifo, costsAsOf } = await this.values(mine);
      out.push({
        id: g.id,
        name: g.name,
        method,
        current: latest ? { version: latest.version, decidedOn: latest.decidedOn, reviewerName: latest.reviewerName } : null,
        itemCount: mine.length,
        bookMinor: book.toString(),
        costsAsOf,
        consequences: [
          // An average of what is on hand is, by definition, what the books carry.
          { method: 'weighted_average', valueMinor: book.toString(), effectMinor: '0' },
          { method: 'fifo', valueMinor: fifo.toString(), effectMinor: (fifo - book).toString() },
        ],
        history: history.map((v) => ({ version: v.version, method: v.method, decidedOn: v.decidedOn, reviewerName: v.reviewerName, reason: v.reason, effectMinor: v.effectMinor.toString(), entryId: v.entryId })),
      });
    }
    return { classes: out };
  }

  async createClass(actor: User, spaceId: string, name: string): Promise<{ id: string; name: string }> {
    await this.business(actor.id, spaceId, 'ledger.post');
    try {
      const [c] = await this.db.insert(itemClasses).values({ spaceId, name: name.trim(), actorUserId: actor.id, createdAt: this.clock.now() }).returning();
      return { id: c!.id, name: c!.name };
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(HttpStatus.CONFLICT, 'class_name_taken', 'There is already a class by that name.');
      throw err;
    }
  }

  /**
   * An item joins a class. Its stock is valued by the class's method from now on, so moving stock between
   * two methods would be a method change by the back door — refused while it has stock on hand.
   */
  async assignClass(actor: User, spaceId: string, itemId: string, classId: string | null): Promise<void> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [item] = await this.db
      .select()
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.spaceId, spaceId)));
    if (!item) throw new AppError(HttpStatus.NOT_FOUND, 'item_not_found', 'No item with this id in the space.');
    if (classId) {
      const [c] = await this.db
        .select({ id: itemClasses.id })
        .from(itemClasses)
        .where(and(eq(itemClasses.id, classId), eq(itemClasses.spaceId, spaceId)));
      if (!c) throw new AppError(HttpStatus.NOT_FOUND, 'class_not_found', 'No such class in this business.');
    }
    const [from, to] = await Promise.all([this.methodOf(spaceId, item.classId), this.methodOf(spaceId, classId)]);
    if (from !== to && (await onHand(this.db, [item.id])).get(item.id)!.quantityMilli > 0n) {
      throw new AppError(HttpStatus.CONFLICT, 'class_change_changes_method', 'That class is valued by another method; move the item while it has no stock, or change the method itself.', { from, to });
    }
    await this.db.update(items).set({ classId }).where(eq(items.id, item.id));
  }

  /**
   * FR-281, FR-283: adopts a method for a class, decided today with a named reviewer. The stock's value
   * moves to the new method's in one entry dated today — inventory against the method-change account —
   * with each item's share recorded as a value-only movement. Earlier periods are not touched.
   */
  async setMethod(actor: User, spaceId: string, input: { classId: string | null; method: ValuationMethod; reviewerName: string; reason?: string }): Promise<ValuationView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    if (input.classId) {
      const [c] = await this.db
        .select({ id: itemClasses.id })
        .from(itemClasses)
        .where(and(eq(itemClasses.id, input.classId), eq(itemClasses.spaceId, spaceId)));
      if (!c) throw new AppError(HttpStatus.NOT_FOUND, 'class_not_found', 'No such class in this business.');
    }
    const current = await this.methodOf(spaceId, input.classId);
    const versions = await this.db
      .select({ version: valuationMethods.version })
      .from(valuationMethods)
      .where(and(eq(valuationMethods.spaceId, spaceId), input.classId ? eq(valuationMethods.classId, input.classId) : isNull(valuationMethods.classId)));
    if (current === input.method && versions.length > 0) throw new AppError(HttpStatus.BAD_REQUEST, 'method_unchanged', 'The class is already valued by that method.');
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const inventory = chart.find((a) => a.templateKey === 'inventory');
    const effectAccount = chart.find((a) => a.templateKey === 'inventory_method_effect');
    if (!inventory || !effectAccount) throw new AppError(HttpStatus.CONFLICT, 'inventory_missing', 'This business has no inventory or method-change account.');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const members = await this.db
      .select()
      .from(items)
      .where(and(eq(items.spaceId, spaceId), eq(items.kind, 'tracked'), input.classId ? eq(items.classId, input.classId) : isNull(items.classId)));
    try {
      await this.db.transaction(async (tx) => {
        await lockItems(
          tx,
          members.map((m) => m.id),
        );
        // Each item's value under the new method, against what the books carry it at now.
        const stock = await onHand(
          tx,
          members.map((m) => m.id),
        );
        const deltas: { itemId: string; delta: bigint }[] = [];
        for (const m of members) {
          const book = stock.get(m.id)!.valueMinor;
          // An average of the layers on hand is the same total: adopting it moves nothing.
          const target = input.method === 'fifo' ? fifoValue(await flowsOf(tx, m.id)) : book;
          if (target !== book) deltas.push({ itemId: m.id, delta: target - book });
        }
        const effect = deltas.reduce((s, d) => s + d.delta, 0n);
        const now = this.clock.now();
        let entryId: string | null = null;
        if (effect !== 0n) {
          const [entry] = await tx
            .insert(journalEntries)
            .values({
              spaceId,
              entryDate: today,
              description: `Cambio de método de valuación: ${input.method === 'fifo' ? 'PEPS' : 'promedio ponderado'}`,
              currency: space.functionalCurrency,
              source: 'system',
              idempotencyKey: `valuation-method:${input.classId ?? 'none'}:${versions.length + 1}`,
              requestHash: `${input.method}:${effect}`,
              actorUserId: actor.id,
              createdAt: now,
            })
            .returning({ id: journalEntries.id });
          const up = effect > 0n;
          const amount = up ? effect : -effect;
          await tx.insert(journalLines).values([
            { entryId: entry!.id, lineNo: 1, accountId: up ? inventory.id : effectAccount.id, direction: 'debit', amountMinor: amount },
            { entryId: entry!.id, lineNo: 2, accountId: up ? effectAccount.id : inventory.id, direction: 'credit', amountMinor: amount },
          ]);
          entryId = entry!.id;
        }
        const [version] = await tx
          .insert(valuationMethods)
          .values({
            spaceId,
            classId: input.classId,
            version: versions.length + 1,
            method: input.method,
            decidedOn: today,
            reviewerName: input.reviewerName.trim(),
            reason: input.reason?.trim() || null,
            effectMinor: effect,
            entryId,
            actorUserId: actor.id,
            createdAt: now,
          })
          .returning({ id: valuationMethods.id });
        // Each item's share, as a value-only movement: stock value stays the sum of its movements.
        if (entryId && deltas.length) {
          await tx.insert(stockMovements).values(
            deltas
              .filter((d) => d.delta !== 0n)
              .map((d) => ({
                spaceId,
                itemId: d.itemId,
                kind: 'method_change' as const,
                movedOn: today,
                quantityMilli: 0n,
                valueMinor: d.delta,
                valuationMethodId: version!.id,
                entryId: entryId!,
                actorUserId: actor.id,
                createdAt: now,
              })),
          );
        }
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) throw new AppError(HttpStatus.CONFLICT, 'method_changed_meanwhile', 'The method changed while you were deciding; look again.');
      throw dbRefusal(err) ?? err;
    }
    return this.view(actor.id, spaceId);
  }

  private async methodOf(spaceId: string, classId: string | null): Promise<ValuationMethod> {
    const rows = await this.db
      .select({ method: valuationMethods.method, version: valuationMethods.version })
      .from(valuationMethods)
      .where(and(eq(valuationMethods.spaceId, spaceId), classId ? eq(valuationMethods.classId, classId) : isNull(valuationMethods.classId)));
    return rows.sort((a, b) => b.version - a.version)[0]?.method ?? DEFAULT_VALUATION_METHOD;
  }

  /** The books' value of these items, their value under FIFO, and the newest cost date behind them. */
  private async values(list: Item[]): Promise<{ book: bigint; fifo: bigint; costsAsOf: string | null }> {
    const stock = await onHand(
      this.db,
      list.map((i) => i.id),
    );
    let book = 0n;
    let fifo = 0n;
    for (const i of list) {
      const s = stock.get(i.id)!;
      book += s.valueMinor;
      fifo += s.quantityMilli > 0n ? fifoValue(await flowsOf(this.db, i.id)) : 0n;
    }
    // FR-282: the newest purchase behind this class's value.
    const dates = list.length
      ? await this.db
          .select({ on: stockMovements.movedOn })
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.kind, 'purchase'),
              inArray(
                stockMovements.itemId,
                list.map((i) => i.id),
              ),
            ),
          )
      : [];
    return { book, fifo, costsAsOf: dates.map((d) => d.on).sort().at(-1) ?? null };
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Stock belongs to a business.');
    return space;
  }
}
