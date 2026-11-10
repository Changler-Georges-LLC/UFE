import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { ValuationMethod } from '@ufe/shared';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import { accounts, AdjustmentReason, Item, ItemKind, items, journalEntries, journalLines, sales, StockMovementKind, stockMovements, supplierBills, User } from '../db/schema';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { formatQuantity, parseQuantity } from './sales.service';
import { availableAt, averageUnitCost, COSTING_METHOD, costOutFor, LocationError, lockItems, methodsFor, onHand, resolveLocation, valueAtAverage } from './stock';

export interface ItemInput {
  name: string;
  unit: string;
  kind: ItemKind;
  costMinor?: string;
  priceMinor?: string;
}

export interface StockPurchaseInput {
  quantity: string;
  /** What the whole lot cost, so no unit price is ever rounded. */
  costMinor: string;
  moneyAccountId: string;
  purchasedOn?: string;
  note?: string;
  /** FR-285: where it came in; the default location when not given. */
  locationId?: string;
}

export interface StockAdjustmentInput {
  /** Stock is short (down) or a count found more than the books (up). */
  direction: 'down' | 'up';
  quantity: string;
  reason: AdjustmentReason;
  adjustedOn?: string;
  note?: string;
  /** FR-285: where it was found short or over; the default location when not given. */
  locationId?: string;
}

/** Only a recount can find stock; theft, damage and the rest only ever take it away. */
const REASONS_THAT_ADD: ReadonlySet<AdjustmentReason> = new Set(['count_correction', 'other']);

export interface ItemView {
  id: string;
  name: string;
  unit: string;
  kind: ItemKind;
  costMinor: string;
  priceMinor: string;
  archived: boolean;
  /** Tracked items only; a service-only item has no stock. */
  onHandQuantity: string | null;
  valueMinor: string | null;
  averageCostMinor: string | null;
  /** FR-098: the date of the newest cost behind the value. */
  lastPurchasedOn: string | null;
  /** US-122 / FR-282: the method its value is by, and the class that chose it. */
  method: ValuationMethod;
  classId: string | null;
}

export interface StockView {
  /** FR-282: the method behind the total — one, or `mixed` when classes use different ones (each item names its own). */
  method: ValuationMethod | 'mixed';
  /** FR-098: the newest purchase behind any value on hand. */
  costsAsOf: string | null;
  valueMinor: string;
  items: ItemView[];
  /** US-048: the latest adjustments, with their reasons — shrinkage in plain sight. */
  adjustments: AdjustmentView[];
}

export interface AdjustmentView {
  id: string;
  itemId: string;
  itemName: string;
  unit: string;
  movedOn: string;
  quantity: string;
  valueMinor: string;
  reason: AdjustmentReason;
  note: string | null;
}

export interface MovementView {
  id: string;
  kind: StockMovementKind;
  movedOn: string;
  quantity: string;
  valueMinor: string;
  /** The sale or bill it came with, by reference; a cash purchase has none. */
  reference: string | null;
  /** US-048: an adjustment's reason; null on a purchase or a sale. */
  reason: AdjustmentReason | null;
  note: string | null;
}

const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/**
 * US-047 / FR-095, FR-096, FR-098: what a business stocks, what it has on hand and what that cost.
 * Value moves only with quantity — a purchase, a sale, and (US-048) an adjustment.
 */
@Injectable()
export class InventoryService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
  ) {}

  async stock(userId: string, spaceId: string): Promise<StockView> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(items).where(eq(items.spaceId, spaceId)).orderBy(asc(items.name));
    const views = await this.views(rows);
    const adjustments = await this.db
      .select({ movement: stockMovements, name: items.name, unit: items.unit })
      .from(stockMovements)
      .innerJoin(items, eq(items.id, stockMovements.itemId))
      .where(and(eq(stockMovements.spaceId, spaceId), eq(stockMovements.kind, 'adjustment')))
      .orderBy(desc(stockMovements.movedOn), desc(stockMovements.createdAt))
      .limit(10);
    const tracked = views.filter((v) => v.kind === 'tracked' && v.valueMinor !== null && BigInt(v.valueMinor) !== 0n);
    const methods = [...new Set(views.filter((v) => v.kind === 'tracked').map((v) => v.method))];
    return {
      method: methods.length > 1 ? 'mixed' : (methods[0] ?? COSTING_METHOD),
      costsAsOf: tracked.map((v) => v.lastPurchasedOn).filter((d): d is string => d !== null).sort().at(-1) ?? null,
      valueMinor: views.reduce((s, v) => s + BigInt(v.valueMinor ?? '0'), 0n).toString(),
      items: views,
      adjustments: adjustments.map(({ movement: m, name, unit }) => ({
        id: m.id,
        itemId: m.itemId,
        itemName: name,
        unit,
        movedOn: m.movedOn,
        quantity: formatQuantity(m.quantityMilli),
        valueMinor: m.valueMinor.toString(),
        reason: m.reason!,
        note: m.note,
      })),
    };
  }

  async item(userId: string, spaceId: string, itemId: string): Promise<{ item: ItemView; movements: MovementView[] }> {
    await this.business(userId, spaceId, 'ledger.read');
    const item = await this.find(spaceId, itemId);
    const rows = await this.db
      .select({ movement: stockMovements, saleRef: sales.reference, billRef: supplierBills.reference })
      .from(stockMovements)
      .leftJoin(sales, eq(sales.id, stockMovements.saleId))
      .leftJoin(supplierBills, eq(supplierBills.id, stockMovements.billId))
      .where(eq(stockMovements.itemId, item.id))
      .orderBy(desc(stockMovements.movedOn), desc(stockMovements.createdAt));
    return {
      item: (await this.views([item]))[0]!,
      movements: rows.map(({ movement: m, saleRef, billRef }) => ({
        id: m.id,
        kind: m.kind,
        movedOn: m.movedOn,
        quantity: formatQuantity(m.quantityMilli),
        valueMinor: m.valueMinor.toString(),
        reference: saleRef ?? billRef ?? null,
        reason: m.reason,
        note: m.note,
      })),
    };
  }

  async create(actor: User, spaceId: string, idempotencyKey: string, input: ItemInput): Promise<ItemView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db.select().from(items).where(and(eq(items.spaceId, spaceId), eq(items.idempotencyKey, idempotencyKey)));
    if (replay) return (await this.views([replay]))[0]!;
    try {
      const [row] = await this.db
        .insert(items)
        .values({
          spaceId,
          name: input.name,
          unit: input.unit,
          kind: input.kind,
          costMinor: BigInt(input.costMinor ?? '0'),
          priceMinor: BigInt(input.priceMinor ?? '0'),
          actorUserId: actor.id,
          idempotencyKey,
          createdAt: this.clock.now(),
        })
        .returning();
      return (await this.views([row!]))[0]!;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db.select().from(items).where(and(eq(items.spaceId, spaceId), eq(items.idempotencyKey, idempotencyKey)));
      if (winner) return (await this.views([winner]))[0]!;
      throw new AppError(HttpStatus.CONFLICT, 'item_name_taken', 'Another item already has this name.');
    }
  }

  /** The kind is fixed once stock has moved: a tracked item's history cannot become a service's. */
  async edit(actor: User, spaceId: string, itemId: string, input: Partial<ItemInput> & { archived?: boolean }): Promise<ItemView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const item = await this.find(spaceId, itemId);
    if (input.kind && input.kind !== item.kind) {
      const [moved] = await this.db.select({ id: stockMovements.id }).from(stockMovements).where(eq(stockMovements.itemId, item.id)).limit(1);
      if (moved) throw new AppError(HttpStatus.CONFLICT, 'item_has_stock_history', 'This item has stock history; its kind cannot change.');
    }
    try {
      const [row] = await this.db
        .update(items)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.unit !== undefined ? { unit: input.unit } : {}),
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(input.costMinor !== undefined ? { costMinor: BigInt(input.costMinor) } : {}),
          ...(input.priceMinor !== undefined ? { priceMinor: BigInt(input.priceMinor) } : {}),
          ...(input.archived !== undefined ? { archivedAt: input.archived ? this.clock.now() : null } : {}),
        })
        .where(eq(items.id, item.id))
        .returning();
      return (await this.views([row!]))[0]!;
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(HttpStatus.CONFLICT, 'item_name_taken', 'Another item already has this name.');
      throw err;
    }
  }

  /** RCP-21: stock bought and paid at once — Dr inventory · Cr money. The cost is capitalised, not expensed. */
  async purchase(actor: User, spaceId: string, itemId: string, idempotencyKey: string, input: StockPurchaseInput): Promise<ItemView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const requestHash = hash(['stock-purchase', itemId, input]);
    const [replay] = await this.db
      .select()
      .from(stockMovements)
      .where(and(eq(stockMovements.spaceId, spaceId), eq(stockMovements.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) {
        throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different purchase.');
      }
      return (await this.views([await this.find(spaceId, replay.itemId)]))[0]!;
    }
    const item = await this.find(spaceId, itemId);
    if (item.kind !== 'tracked') throw new AppError(HttpStatus.CONFLICT, 'item_not_tracked', 'A service-only item has no stock to buy.');
    if (item.archivedAt) throw new AppError(HttpStatus.CONFLICT, 'item_archived', 'This item is no longer in use.');
    const quantityMilli = parseQuantity(input.quantity);
    if (quantityMilli === null) throw new AppError(HttpStatus.BAD_REQUEST, 'quantity_invalid', 'A quantity is positive, with at most three decimals.');
    const today = this.today(space.timezone);
    const purchasedOn = input.purchasedOn ?? today;
    if (purchasedOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A purchase is made today or before.');
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const money = chart.find((a) => a.id === input.moneyAccountId);
    if (!money) return this.privacy.accountNotFound(actor.id, spaceId, input.moneyAccountId, 'buy', HttpStatus.BAD_REQUEST);
    if (!money.moneyKind || money.moneyKind === 'credit_card' || money.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A cash purchase is paid from cash or a bank account.');
    }
    const inventory = chart.find((a) => a.templateKey === 'inventory');
    if (!inventory) throw new AppError(HttpStatus.CONFLICT, 'inventory_missing', 'This business has no inventory account.');
    const cost = BigInt(input.costMinor);
    const locationId = await this.location(spaceId, input.locationId);

    try {
      await this.db.transaction(async (tx) => {
        await lockItems(tx, [item.id]);
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: purchasedOn,
            description: `Compra de ${item.name}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:stock-purchase`,
            requestHash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: inventory.id, direction: 'debit', amountMinor: cost },
          { entryId: entry!.id, lineNo: 2, accountId: money.id, direction: 'credit', amountMinor: cost },
        ]);
        await tx.insert(stockMovements).values({
          spaceId,
          itemId: item.id,
          kind: 'purchase',
          movedOn: purchasedOn,
          quantityMilli,
          valueMinor: cost,
          locationId,
          idempotencyKey,
          requestHash,
          note: input.note ?? null,
          entryId: entry!.id,
          actorUserId: actor.id,
          createdAt: this.clock.now(),
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) return this.purchase(actor, spaceId, itemId, idempotencyKey, input);
      throw dbRefusal(err) ?? err;
    }
    return (await this.views([item]))[0]!;
  }

  /**
   * US-048 / FR-097, RCP-23: stock adjusted with a reason — quantity and value move together.
   * Down: Dr inventory shrinkage · Cr inventory, at weighted average. Up (a recount): the reverse, at
   * the current average. The reason is kept on the movement, so shrinkage is visible, never absorbed.
   */
  async adjust(actor: User, spaceId: string, itemId: string, idempotencyKey: string, input: StockAdjustmentInput): Promise<ItemView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const requestHash = hash(['stock-adjustment', itemId, input]);
    const [replay] = await this.db
      .select()
      .from(stockMovements)
      .where(and(eq(stockMovements.spaceId, spaceId), eq(stockMovements.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) {
        throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different adjustment.');
      }
      return (await this.views([await this.find(spaceId, replay.itemId)]))[0]!;
    }
    const item = await this.find(spaceId, itemId);
    if (item.kind !== 'tracked') throw new AppError(HttpStatus.CONFLICT, 'item_not_tracked', 'A service-only item has no stock to adjust.');
    if (item.archivedAt) throw new AppError(HttpStatus.CONFLICT, 'item_archived', 'This item is no longer in use.');
    const quantityMilli = parseQuantity(input.quantity);
    if (quantityMilli === null) throw new AppError(HttpStatus.BAD_REQUEST, 'quantity_invalid', 'A quantity is positive, with at most three decimals.');
    if (input.direction === 'up' && !REASONS_THAT_ADD.has(input.reason)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'reason_only_removes', 'Only a count correction can add stock.');
    }
    if (input.reason === 'other' && !input.note?.trim()) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'note_required', 'Say why, when the reason is "other".');
    }
    const today = this.today(space.timezone);
    const adjustedOn = input.adjustedOn ?? today;
    if (adjustedOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'An adjustment is dated today or before.');
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const inventory = chart.find((a) => a.templateKey === 'inventory');
    const shrinkage = chart.find((a) => a.templateKey === 'inventory_shrinkage');
    if (!inventory || !shrinkage) throw new AppError(HttpStatus.CONFLICT, 'inventory_missing', 'This business has no inventory or shrinkage account.');
    const locationId = await this.location(spaceId, input.locationId);

    try {
      await this.db.transaction(async (tx) => {
        await lockItems(tx, [item.id]);
        const stock = (await onHand(tx, [item.id])).get(item.id)!;
        if (input.direction === 'down' && quantityMilli > stock.quantityMilli) {
          throw new AppError(HttpStatus.CONFLICT, 'insufficient_stock', 'There is not that much on hand to adjust.', {
            itemId: item.id,
            name: item.name,
            onHand: formatQuantity(stock.quantityMilli),
          });
        }
        // FR-285: what goes missing goes missing from somewhere — no more than is there.
        if (input.direction === 'down') {
          const there = await availableAt(tx, spaceId, item.id, locationId);
          if (quantityMilli > there) {
            throw new AppError(HttpStatus.CONFLICT, 'insufficient_stock_at_location', 'There is not that much at that location.', { itemId: item.id, name: item.name, atLocation: formatQuantity(there) });
          }
        }
        // Found stock goes in at the average; with nothing on hand there is no cost to use — buy it instead.
        // US-122: stock that went missing leaves at its method's cost; stock found comes back at the average.
        const method = (await methodsFor(tx, [item.id])).get(item.id)!;
        const value = input.direction === 'down' ? await costOutFor(tx, item.id, method, stock, quantityMilli) : valueAtAverage(stock, quantityMilli);
        if (value <= 0n) {
          throw new AppError(HttpStatus.CONFLICT, 'no_cost_basis', 'There is no cost to value this adjustment at; record a purchase instead.');
        }
        const down = input.direction === 'down';
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: adjustedOn,
            description: `Ajuste de inventario: ${item.name}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:stock-adjustment`,
            requestHash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: down ? shrinkage.id : inventory.id, direction: 'debit', amountMinor: value },
          { entryId: entry!.id, lineNo: 2, accountId: down ? inventory.id : shrinkage.id, direction: 'credit', amountMinor: value },
        ]);
        await tx.insert(stockMovements).values({
          spaceId,
          itemId: item.id,
          kind: 'adjustment',
          movedOn: adjustedOn,
          quantityMilli: down ? -quantityMilli : quantityMilli,
          valueMinor: down ? -value : value,
          locationId,
          idempotencyKey,
          requestHash,
          reason: input.reason,
          note: input.note?.trim() || null,
          entryId: entry!.id,
          actorUserId: actor.id,
          createdAt: this.clock.now(),
        });
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) return this.adjust(actor, spaceId, itemId, idempotencyKey, input);
      throw dbRefusal(err) ?? err;
    }
    return (await this.views([item]))[0]!;
  }

  async views(rows: Item[]): Promise<ItemView[]> {
    const tracked = rows.filter((r) => r.kind === 'tracked').map((r) => r.id);
    const stock = await onHand(this.db, tracked);
    const lastPurchases =
      tracked.length === 0
        ? []
        : await this.db
            .select({ itemId: stockMovements.itemId, on: sql<string>`max(${stockMovements.movedOn})::text` })
            .from(stockMovements)
            .where(and(inArray(stockMovements.itemId, tracked), eq(stockMovements.kind, 'purchase')))
            .groupBy(stockMovements.itemId);
    const lastOn = new Map(lastPurchases.map((r) => [r.itemId, r.on]));
    const methodOf = await methodsFor(
      this.db,
      rows.map((r) => r.id),
    );
    return rows.map((r) => {
      const s = r.kind === 'tracked' ? stock.get(r.id)! : null;
      return {
        id: r.id,
        name: r.name,
        unit: r.unit,
        kind: r.kind,
        costMinor: r.costMinor.toString(),
        priceMinor: r.priceMinor.toString(),
        archived: r.archivedAt !== null,
        onHandQuantity: s ? formatQuantity(s.quantityMilli) : null,
        valueMinor: s ? s.valueMinor.toString() : null,
        averageCostMinor: s ? averageUnitCost(s).toString() : null,
        lastPurchasedOn: s ? (lastOn.get(r.id) ?? null) : null,
        method: methodOf.get(r.id)!,
        classId: r.classId,
      };
    });
  }

  private async find(spaceId: string, id: string): Promise<Item> {
    const [row] = await this.db.select().from(items).where(and(eq(items.id, id), eq(items.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'item_not_found', 'No item with this id in the business.');
    return row;
  }

  /** FR-285: the named location, if it is this business's and in use, or the default. */
  private async location(spaceId: string, locationId?: string): Promise<string> {
    try {
      return await resolveLocation(this.db, spaceId, locationId);
    } catch (err) {
      if (err instanceof LocationError) throw new AppError(HttpStatus.BAD_REQUEST, 'location_not_found', 'No such location in use in this business.');
      throw err;
    }
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Stock belongs to a business.');
    return space;
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}
