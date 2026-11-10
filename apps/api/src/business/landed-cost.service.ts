import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { LandedCostBasis } from '@ufe/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { allocate } from '../common/allocate';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, items, journalEntries, journalLines, landedCostAllocations, landedCostCharges, landedCosts, stockMovements, User } from '../db/schema';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { formatQuantity } from './sales.service';
import { lockItems } from './stock';

export interface LandedCostInput {
  landedOn: string;
  reference?: string;
  basis: LandedCostBasis;
  purchaseIds: string[];
  charges: { description: string; amountMinor: string; moneyAccountId: string }[];
}

export interface PurchaseView {
  id: string;
  itemId: string;
  itemName: string;
  unit: string;
  movedOn: string;
  quantity: string;
  valueMinor: string;
  /** Freight and duty already spread onto it. */
  landedMinor: string;
  /** False once any of the item has gone out since: its charges would land on stock no longer there. */
  eligible: boolean;
}

export interface LandedCostView {
  id: string;
  landedOn: string;
  reference: string | null;
  basis: LandedCostBasis;
  totalChargesMinor: string;
  entryId: string;
  charges: { lineNo: number; description: string; amountMinor: string; moneyAccountId: string }[];
  /** INV-35: each purchase's share, by the stated basis, summing exactly to the charges. */
  allocations: { purchaseId: string; itemId: string; itemName: string; weight: string; allocatedMinor: string }[];
}

const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

/**
 * E28 / US-123 / FR-284, AC-28.2: freight, duty and insurance spread over the goods they brought in, by
 * value or by quantity, with the largest-remainder rule so the shares sum exactly to the charges. The
 * goods' cost — and so every later cost of sale — carries them; the charges are paid from money accounts.
 */
@Injectable()
export class LandedCostService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
  ) {}

  async view(userId: string, spaceId: string): Promise<{ purchases: PurchaseView[]; landedCosts: LandedCostView[] }> {
    await this.business(userId, spaceId, 'ledger.read');
    const purchases = await this.purchases(spaceId);
    const rows = await this.db.select().from(landedCosts).where(eq(landedCosts.spaceId, spaceId)).orderBy(desc(landedCosts.landedOn), desc(landedCosts.createdAt));
    return { purchases, landedCosts: await this.views(rows.map((r) => r.id)) };
  }

  async create(actor: User, spaceId: string, idempotencyKey: string, input: LandedCostInput): Promise<LandedCostView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const requestHash = hash(['landed-cost', input]);
    const [replay] = await this.db
      .select()
      .from(landedCosts)
      .where(and(eq(landedCosts.spaceId, spaceId), eq(landedCosts.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different landed cost.');
      return (await this.views([replay.id]))[0]!;
    }
    const ids = [...new Set(input.purchaseIds)];
    if (ids.length === 0) throw new AppError(HttpStatus.BAD_REQUEST, 'purchases_required', 'Choose the purchases the charges brought in.');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    if (input.landedOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'Charges are recorded today or before.');
    const found = await this.db
      .select()
      .from(stockMovements)
      .where(and(eq(stockMovements.spaceId, spaceId), eq(stockMovements.kind, 'purchase'), inArray(stockMovements.id, ids)));
    if (found.length !== ids.length) throw new AppError(HttpStatus.BAD_REQUEST, 'purchase_not_found', 'One of those is not a purchase of goods in this business.');
    const purchases = ids.map((id) => found.find((f) => f.id === id)!);
    if (purchases.some((p) => p.movedOn > input.landedOn)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'before_purchase', 'Charges cannot be dated before the goods were bought.');
    }
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    for (const c of input.charges) {
      const a = chart.find((x) => x.id === c.moneyAccountId);
      if (!a || !a.moneyKind || a.isGroup || a.archivedAt || a.currency !== space.functionalCurrency) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'money_account_invalid', 'Choose the money account each charge was paid from.', { accountId: c.moneyAccountId });
      }
    }
    const inventory = chart.find((a) => a.templateKey === 'inventory');
    if (!inventory) throw new AppError(HttpStatus.CONFLICT, 'inventory_missing', 'This business has no inventory account.');
    const total = input.charges.reduce((s, c) => s + BigInt(c.amountMinor), 0n);
    // FR-284: the stated basis — what each purchase cost, or how much of it came in.
    const weights = purchases.map((p) => (input.basis === 'value' ? p.valueMinor : p.quantityMilli));
    const shares = allocate(total, weights);

    try {
      const id = await this.db.transaction(async (tx) => {
        await lockItems(tx, [...new Set(purchases.map((p) => p.itemId))]);
        // The charges belong on the goods while they are all still here; once any has gone, they would be
        // a cost of what was sold, and are an expense instead.
        const gone = await this.movedSince(tx, purchases);
        if (gone) {
          throw new AppError(HttpStatus.CONFLICT, 'goods_already_moved', 'Some of those goods have already been sold or adjusted; record these charges as an expense instead.', {
            purchaseId: gone,
          });
        }
        const now = this.clock.now();
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: input.landedOn,
            description: `Costos de importación${input.reference ? `: ${input.reference.trim()}` : ''}`,
            currency: space.functionalCurrency,
            source: 'system',
            idempotencyKey: `${idempotencyKey}:landed-cost`,
            requestHash,
            actorUserId: actor.id,
            createdAt: now,
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: inventory.id, direction: 'debit', amountMinor: total },
          ...input.charges.map((c, i) => ({ entryId: entry!.id, lineNo: i + 2, accountId: c.moneyAccountId, direction: 'credit' as const, amountMinor: BigInt(c.amountMinor) })),
        ]);
        const [landed] = await tx
          .insert(landedCosts)
          .values({
            spaceId,
            landedOn: input.landedOn,
            reference: input.reference?.trim() || null,
            basis: input.basis,
            totalChargesMinor: total,
            entryId: entry!.id,
            actorUserId: actor.id,
            idempotencyKey,
            requestHash,
            createdAt: now,
          })
          .returning({ id: landedCosts.id });
        await tx.insert(landedCostCharges).values(
          input.charges.map((c, i) => ({ spaceId, landedCostId: landed!.id, lineNo: i + 1, description: c.description.trim(), amountMinor: BigInt(c.amountMinor), moneyAccountId: c.moneyAccountId })),
        );
        await tx.insert(landedCostAllocations).values(
          purchases.map((p, i) => ({ spaceId, landedCostId: landed!.id, purchaseMovementId: p.id, itemId: p.itemId, weight: weights[i]!, allocatedMinor: shares[i]! })),
        );
        // Each share joins its purchase's cost: stock value stays the sum of its movements.
        const moving = purchases.map((p, i) => ({ p, share: shares[i]! })).filter((x) => x.share > 0n);
        if (moving.length) {
          await tx.insert(stockMovements).values(
            moving.map(({ p, share }) => ({
              spaceId,
              itemId: p.itemId,
              kind: 'landed_cost' as const,
              movedOn: input.landedOn,
              quantityMilli: 0n,
              valueMinor: share,
              landedCostId: landed!.id,
              appliesToMovementId: p.id,
              entryId: entry!.id,
              actorUserId: actor.id,
              createdAt: now,
            })),
          );
        }
        return landed!.id;
      });
      return (await this.views([id]))[0]!;
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) return this.create(actor, spaceId, idempotencyKey, input);
      throw dbRefusal(err) ?? err;
    }
  }

  /** The first purchase any of whose item has gone out since it came in, or null. */
  private async movedSince(db: Database | Parameters<Parameters<Database['transaction']>[0]>[0], purchases: (typeof stockMovements.$inferSelect)[]): Promise<string | null> {
    for (const p of purchases) {
      const [out] = await db
        .select({ id: stockMovements.id })
        .from(stockMovements)
        .where(
          and(
            eq(stockMovements.itemId, p.itemId),
            sql`${stockMovements.quantityMilli} < 0`,
            sql`(${stockMovements.movedOn}, ${stockMovements.createdAt}) > (${p.movedOn}::date, ${p.createdAt.toISOString()}::timestamptz)`,
          ),
        )
        .limit(1);
      if (out) return p.id;
    }
    return null;
  }

  private async purchases(spaceId: string): Promise<PurchaseView[]> {
    const rows = await this.db
      .select({ m: stockMovements, name: items.name, unit: items.unit })
      .from(stockMovements)
      .innerJoin(items, eq(items.id, stockMovements.itemId))
      .where(and(eq(stockMovements.spaceId, spaceId), eq(stockMovements.kind, 'purchase')))
      .orderBy(desc(stockMovements.movedOn), desc(stockMovements.createdAt))
      .limit(50);
    const landed = rows.length
      ? await this.db
          .select({ purchaseId: landedCostAllocations.purchaseMovementId, total: sql<string>`sum(${landedCostAllocations.allocatedMinor})::text` })
          .from(landedCostAllocations)
          .where(
            inArray(
              landedCostAllocations.purchaseMovementId,
              rows.map((r) => r.m.id),
            ),
          )
          .groupBy(landedCostAllocations.purchaseMovementId)
      : [];
    const out: PurchaseView[] = [];
    for (const { m, name, unit } of rows) {
      out.push({
        id: m.id,
        itemId: m.itemId,
        itemName: name,
        unit,
        movedOn: m.movedOn,
        quantity: formatQuantity(m.quantityMilli),
        valueMinor: m.valueMinor.toString(),
        landedMinor: landed.find((l) => l.purchaseId === m.id)?.total ?? '0',
        eligible: (await this.movedSince(this.db, [m])) === null,
      });
    }
    return out;
  }

  private async views(ids: string[]): Promise<LandedCostView[]> {
    if (ids.length === 0) return [];
    const [rows, charges, allocations] = await Promise.all([
      this.db.select().from(landedCosts).where(inArray(landedCosts.id, ids)),
      this.db.select().from(landedCostCharges).where(inArray(landedCostCharges.landedCostId, ids)),
      this.db
        .select({ a: landedCostAllocations, name: items.name })
        .from(landedCostAllocations)
        .innerJoin(items, eq(items.id, landedCostAllocations.itemId))
        .where(inArray(landedCostAllocations.landedCostId, ids)),
    ]);
    return ids.map((id) => {
      const r = rows.find((x) => x.id === id)!;
      return {
        id: r.id,
        landedOn: r.landedOn,
        reference: r.reference,
        basis: r.basis,
        totalChargesMinor: r.totalChargesMinor.toString(),
        entryId: r.entryId,
        charges: charges
          .filter((c) => c.landedCostId === id)
          .sort((a, b) => a.lineNo - b.lineNo)
          .map((c) => ({ lineNo: c.lineNo, description: c.description, amountMinor: c.amountMinor.toString(), moneyAccountId: c.moneyAccountId })),
        allocations: allocations
          .filter(({ a }) => a.landedCostId === id)
          .map(({ a, name }) => ({ purchaseId: a.purchaseMovementId, itemId: a.itemId, itemName: name, weight: a.weight.toString(), allocatedMinor: a.allocatedMinor.toString() })),
      };
    });
  }

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Stock belongs to a business.');
    return space;
  }
}
