import { DEFAULT_VALUATION_METHOD, type ValuationMethod } from '@ufe/shared';
import { asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/database';
import { items, stockMovements, valuationMethods } from '../db/schema';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** FR-098: the method v1 used for everything, and still the default (US-122 lets a class choose). */
export const COSTING_METHOD = DEFAULT_VALUATION_METHOD;

export interface OnHand {
  quantityMilli: bigint;
  valueMinor: bigint;
}

/**
 * What is on hand of each item, and what it cost — the sum of its movements. Inside a transaction,
 * call `lockItems` first so two sales cannot both take the last of it.
 */
export async function onHand(db: Database | Tx, itemIds: string[]): Promise<Map<string, OnHand>> {
  const result = new Map<string, OnHand>(itemIds.map((id) => [id, { quantityMilli: 0n, valueMinor: 0n }]));
  if (itemIds.length === 0) return result;
  const rows = await db
    .select({
      itemId: stockMovements.itemId,
      quantity: sql<string>`sum(${stockMovements.quantityMilli})::text`,
      value: sql<string>`sum(${stockMovements.valueMinor})::text`,
    })
    .from(stockMovements)
    .where(inArray(stockMovements.itemId, itemIds))
    .groupBy(stockMovements.itemId);
  for (const r of rows) result.set(r.itemId, { quantityMilli: BigInt(r.quantity), valueMinor: BigInt(r.value) });
  return result;
}

/** Locks the items' rows, in a fixed order, for the length of the transaction. */
export async function lockItems(tx: Tx, itemIds: string[]): Promise<void> {
  if (itemIds.length === 0) return;
  await tx.select({ id: items.id }).from(items).where(inArray(items.id, [...itemIds].sort())).orderBy(items.id).for('update');
}

/**
 * Weighted average (FR-098): taking `quantityMilli` out of what is on hand costs its share of the
 * value, rounded half up. Taking everything takes the whole value, so no cent is ever left behind.
 */
export function costOut(stock: OnHand, quantityMilli: bigint): bigint {
  if (quantityMilli >= stock.quantityMilli) return stock.valueMinor;
  return (2n * stock.valueMinor * quantityMilli + stock.quantityMilli) / (2n * stock.quantityMilli);
}

/**
 * US-048: stock found on a count goes back in at the current average, rounded half up — its value
 * neither raises nor lowers the cost of what is already there.
 */
export function valueAtAverage(stock: OnHand, quantityMilli: bigint): bigint {
  if (stock.quantityMilli <= 0n) return 0n;
  return (2n * stock.valueMinor * quantityMilli + stock.quantityMilli) / (2n * stock.quantityMilli);
}

/** Per unit, rounded half up; zero when nothing is on hand. */
export function averageUnitCost(stock: OnHand): bigint {
  if (stock.quantityMilli <= 0n) return 0n;
  return (2n * stock.valueMinor * 1000n + stock.quantityMilli) / (2n * stock.quantityMilli);
}

/** A movement as FIFO reads it: what came in or went out, in the order it happened. */
export interface Flow {
  quantityMilli: bigint;
  valueMinor: bigint;
  /** The movement's own id, so a landed cost can find the purchase it adds to. */
  id?: string;
  /** US-123: a landed cost's value belongs to this purchase's layer. */
  appliesTo?: string | null;
}

interface Layer {
  id?: string;
  quantityMilli: bigint;
  valueMinor: bigint;
  /** Still on hand of this layer. */
  remainingMilli: bigint;
}

/** A layer's value for what is left of it, rounded half up — so consuming a layer in parts never loses a cent. */
const layerValue = (l: Layer, remaining: bigint) => (remaining === l.quantityMilli ? l.valueMinor : (2n * l.valueMinor * remaining + l.quantityMilli) / (2n * l.quantityMilli));

/**
 * US-122 / FIFO: what is on hand, layer by layer — every inflow is a layer at what it cost, and every
 * outflow takes from the oldest first. A value-only movement (a method change) carries no quantity and
 * makes no layer. Outflows beyond what came in are not possible: stock never goes below zero.
 */
export function fifoLayers(flows: Flow[]): Layer[] {
  const layers: Layer[] = [];
  for (const f of flows) {
    if (f.quantityMilli > 0n) layers.push({ id: f.id, quantityMilli: f.quantityMilli, valueMinor: f.valueMinor, remainingMilli: f.quantityMilli });
    // US-123: freight and duty join the layer of the goods they brought in. Should part of it be gone
    // already (a sale dated earlier, entered later), the layer is re-based on what is left, so the whole
    // charge stays with the stock — as it does in the books.
    else if (f.quantityMilli === 0n && f.appliesTo) {
      const layer = layers.find((l) => l.id === f.appliesTo && l.remainingMilli > 0n);
      if (layer) {
        layer.valueMinor = layerValue(layer, layer.remainingMilli) + f.valueMinor;
        layer.quantityMilli = layer.remainingMilli;
      }
    } else if (f.quantityMilli < 0n) {
      let out = -f.quantityMilli;
      for (const l of layers) {
        if (out === 0n) break;
        const take = l.remainingMilli < out ? l.remainingMilli : out;
        l.remainingMilli -= take;
        out -= take;
      }
    }
  }
  return layers.filter((l) => l.remainingMilli > 0n);
}

/** What the stock on hand is worth under FIFO: its layers, each at its own cost. */
export function fifoValue(flows: Flow[]): bigint {
  return fifoLayers(flows).reduce((s, l) => s + layerValue(l, l.remainingMilli), 0n);
}

/** What taking `quantityMilli` out costs under FIFO: the oldest layers first, each at its own cost. */
export function fifoCostOut(flows: Flow[], quantityMilli: bigint): bigint {
  let out = quantityMilli;
  let cost = 0n;
  for (const l of fifoLayers(flows)) {
    if (out === 0n) break;
    const take = l.remainingMilli < out ? l.remainingMilli : out;
    cost += layerValue(l, l.remainingMilli) - layerValue(l, l.remainingMilli - take);
    out -= take;
  }
  return cost;
}

/** FR-281: the method each item is costed by now — its class's latest version, or the default. */
export async function methodsFor(db: Database | Tx, itemIds: string[]): Promise<Map<string, ValuationMethod>> {
  const out = new Map<string, ValuationMethod>(itemIds.map((id) => [id, DEFAULT_VALUATION_METHOD]));
  if (itemIds.length === 0) return out;
  const rows = await db.select({ id: items.id, spaceId: items.spaceId, classId: items.classId }).from(items).where(inArray(items.id, itemIds));
  if (rows.length === 0) return out;
  const versions = await db
    .select({ classId: valuationMethods.classId, method: valuationMethods.method, version: valuationMethods.version })
    .from(valuationMethods)
    .where(eq(valuationMethods.spaceId, rows[0]!.spaceId))
    .orderBy(desc(valuationMethods.version));
  for (const r of rows) {
    const v = versions.find((x) => x.classId === r.classId);
    if (v) out.set(r.id, v.method);
  }
  return out;
}

/** An item's movements in the order they happened, as FIFO reads them. */
export async function flowsOf(db: Database | Tx, itemId: string): Promise<Flow[]> {
  return db
    .select({ id: stockMovements.id, quantityMilli: stockMovements.quantityMilli, valueMinor: stockMovements.valueMinor, appliesTo: stockMovements.appliesToMovementId })
    .from(stockMovements)
    .where(eq(stockMovements.itemId, itemId))
    .orderBy(asc(stockMovements.movedOn), asc(stockMovements.createdAt), asc(stockMovements.id));
}

/**
 * The cost of taking stock out, by the item's method. Taking everything takes the whole value either
 * way, so no cent is ever left behind on an empty shelf.
 */
export async function costOutFor(db: Database | Tx, itemId: string, method: ValuationMethod, stock: OnHand, quantityMilli: bigint): Promise<bigint> {
  if (quantityMilli >= stock.quantityMilli) return stock.valueMinor;
  if (method === 'weighted_average') return costOut(stock, quantityMilli);
  return fifoCostOut(await flowsOf(db, itemId), quantityMilli);
}

/**
 * E28 / FR-285, FR-286: how much of each item is at each location, and how much is in transit. A location
 * holds what moved in or out there, less what was sent away, plus what arrived; what was sent and not yet
 * received is at neither end. Every location and the transit together come to the item's total.
 */
export async function locationStock(db: Database | Tx, spaceId: string, itemIds?: string[]): Promise<{ at: Map<string, Map<string, bigint>>; inTransit: Map<string, bigint> }> {
  const only = itemIds ? (itemIds.length ? sql`and item_id in (${sql.join(itemIds.map((i) => sql`${i}::uuid`), sql`, `)})` : sql`and false`) : sql``;
  const rows = (
    await db.execute(sql`
      select item_id as "itemId", location_id as "locationId", sum(q)::text as q from (
        select item_id, location_id, quantity_milli as q from stock_movements where space_id = ${spaceId} and quantity_milli <> 0 ${only}
        union all
        select item_id, from_location_id, -quantity_milli from stock_transfers where space_id = ${spaceId} ${only}
        union all
        select item_id, to_location_id, quantity_milli from stock_transfers where space_id = ${spaceId} and state = 'received' ${only}
      ) x group by item_id, location_id
    `)
  ).rows as { itemId: string; locationId: string; q: string }[];
  const transit = (
    await db.execute(sql`
      select item_id as "itemId", sum(quantity_milli)::text as q from stock_transfers
       where space_id = ${spaceId} and state = 'in_transit' ${only} group by item_id
    `)
  ).rows as { itemId: string; q: string }[];
  const at = new Map<string, Map<string, bigint>>();
  for (const r of rows) {
    const m = at.get(r.itemId) ?? new Map<string, bigint>();
    m.set(r.locationId, BigInt(r.q));
    at.set(r.itemId, m);
  }
  return { at, inTransit: new Map(transit.map((r) => [r.itemId, BigInt(r.q)])) };
}

/** FR-285: what of an item is at one location now — the most that can leave from there. */
export async function availableAt(db: Database | Tx, spaceId: string, itemId: string, locationId: string): Promise<bigint> {
  const { at } = await locationStock(db, spaceId, [itemId]);
  return at.get(itemId)?.get(locationId) ?? 0n;
}

/**
 * FR-285: the location a movement happens at — the one named, if it is this business's and in use, or
 * the business's default (made on first use by `ufe_default_location`, migration 0079).
 */
export async function resolveLocation(db: Database | Tx, spaceId: string, locationId?: string): Promise<string> {
  if (!locationId) {
    const r = (await db.execute(sql`select ufe_default_location(${spaceId}::uuid)::text as id`)).rows as { id: string }[];
    return r[0]!.id;
  }
  const r = (await db.execute(sql`select id::text as id, archived_at from stock_locations where id = ${locationId}::uuid and space_id = ${spaceId}::uuid`)).rows as {
    id: string;
    archived_at: string | null;
  }[];
  if (!r[0] || r[0].archived_at) throw new LocationError();
  return r[0].id;
}

/** A location that is not this business's, or no longer in use. */
export class LocationError extends Error {
  constructor() {
    super('location_not_found');
  }
}
