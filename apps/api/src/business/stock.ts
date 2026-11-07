import { inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/database';
import { items, stockMovements } from '../db/schema';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** FR-098: the one valuation method v1 uses, named wherever a stock value is shown. */
export const COSTING_METHOD = 'weighted_average' as const;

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
