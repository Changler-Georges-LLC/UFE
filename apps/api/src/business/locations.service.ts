import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { CountResolution, TransferState } from '@ufe/shared';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { allocate } from '../common/allocate';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { items, stockCountLines, stockCounts, stockLocations, stockMovements, stockTransfers, User } from '../db/schema';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { InventoryService } from './inventory.service';
import { formatQuantity, parseQuantity } from './sales.service';
import { availableAt, LocationError, locationStock, lockItems, methodsFor, onHand, resolveLocation } from './stock';

export interface LocationView {
  id: string;
  /** Null for the default location: the reader's own word for "main". */
  name: string | null;
  isDefault: boolean;
  archived: boolean;
}

export interface ItemAcrossLocations {
  itemId: string;
  name: string;
  unit: string;
  method: string;
  totalQuantity: string;
  totalValueMinor: string;
  /** FR-285, AC-28.3: each location's share; with what is in transit, they add up to the totals exactly. */
  byLocation: { locationId: string; quantity: string; valueMinor: string }[];
  inTransit: { quantity: string; valueMinor: string };
}

export interface TransferView {
  id: string;
  itemId: string;
  itemName: string;
  unit: string;
  fromLocationId: string;
  toLocationId: string;
  quantity: string;
  state: TransferState;
  sentOn: string;
  receivedOn: string | null;
  note: string | null;
}

export interface CountView {
  id: string;
  locationId: string;
  countedOn: string;
  /** FR-287: done only when every line is matched, adjusted or carried with a reason. */
  open: boolean;
  lines: {
    itemId: string;
    itemName: string;
    unit: string;
    expected: string;
    counted: string;
    variance: string;
    resolution: CountResolution | null;
    reason: string | null;
  }[];
}

export interface LocationsView {
  locations: LocationView[];
  items: ItemAcrossLocations[];
  /** AC-28.3: the value at each location and in transit, and the total they come to. */
  totals: { byLocation: { locationId: string; valueMinor: string }[]; inTransitMinor: string; totalMinor: string };
  transfers: TransferView[];
  counts: CountView[];
}

/**
 * E28 / FR-285–FR-287, AC-28.3: stock held per location — a total is always the sum of its locations
 * and what is in transit between them. A transfer moves quantity, never value; a count's variance is
 * either brought into the books or carried with a reason, never left unexplained.
 */
@Injectable()
export class LocationsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly inventory: InventoryService,
  ) {}

  async view(userId: string, spaceId: string): Promise<LocationsView> {
    await this.business(userId, spaceId, 'ledger.read');
    await resolveLocation(this.db, spaceId);
    const locations = await this.db.select().from(stockLocations).where(eq(stockLocations.spaceId, spaceId)).orderBy(desc(stockLocations.isDefault), asc(stockLocations.name));
    const tracked = await this.db
      .select()
      .from(items)
      .where(and(eq(items.spaceId, spaceId), eq(items.kind, 'tracked')))
      .orderBy(asc(items.name));
    const ids = tracked.map((i) => i.id);
    const [stock, where, methods] = await Promise.all([onHand(this.db, ids), locationStock(this.db, spaceId, ids), methodsFor(this.db, ids)]);
    const order = locations.map((l) => l.id);
    const valueAt = new Map(order.map((id) => [id, 0n]));
    let transitTotal = 0n;
    const out: ItemAcrossLocations[] = [];
    for (const item of tracked) {
      const s = stock.get(item.id)!;
      const atLoc = where.at.get(item.id) ?? new Map<string, bigint>();
      const transit = where.inTransit.get(item.id) ?? 0n;
      if (s.quantityMilli === 0n && s.valueMinor === 0n && transit === 0n) continue;
      // AC-28.3: the item's value spread over where it is, by quantity, so the parts sum exactly to it.
      const places = order.filter((id) => (atLoc.get(id) ?? 0n) > 0n);
      const weights = [...places.map((id) => atLoc.get(id)!), ...(transit > 0n ? [transit] : [])];
      const shares = weights.length && s.valueMinor >= 0n ? allocate(s.valueMinor, weights) : [];
      const byLocation = places.map((id, i) => ({ locationId: id, quantity: formatQuantity(atLoc.get(id)!), valueMinor: (shares[i] ?? 0n).toString() }));
      const transitValue = transit > 0n ? (shares[places.length] ?? 0n) : 0n;
      // A value with nowhere to sit (rare: value without quantity) stays at the default location.
      if (weights.length === 0 && s.valueMinor !== 0n) byLocation.push({ locationId: order[0]!, quantity: '0', valueMinor: s.valueMinor.toString() });
      for (const b of byLocation) valueAt.set(b.locationId, valueAt.get(b.locationId)! + BigInt(b.valueMinor));
      transitTotal += transitValue;
      out.push({
        itemId: item.id,
        name: item.name,
        unit: item.unit,
        method: methods.get(item.id)!,
        totalQuantity: formatQuantity(s.quantityMilli),
        totalValueMinor: s.valueMinor.toString(),
        byLocation,
        inTransit: { quantity: formatQuantity(transit), valueMinor: transitValue.toString() },
      });
    }
    const total = out.reduce((sum, i) => sum + BigInt(i.totalValueMinor), 0n);
    return {
      locations: locations.map((l) => ({ id: l.id, name: l.name, isDefault: l.isDefault, archived: l.archivedAt !== null })),
      items: out,
      totals: { byLocation: order.map((id) => ({ locationId: id, valueMinor: valueAt.get(id)!.toString() })), inTransitMinor: transitTotal.toString(), totalMinor: total.toString() },
      transfers: await this.transferViews(spaceId),
      counts: await this.countViews(spaceId),
    };
  }

  async createLocation(actor: User, spaceId: string, name: string): Promise<LocationView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    await resolveLocation(this.db, spaceId);
    try {
      const [l] = await this.db.insert(stockLocations).values({ spaceId, name: name.trim(), actorUserId: actor.id, createdAt: this.clock.now() }).returning();
      return { id: l!.id, name: l!.name, isDefault: false, archived: false };
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(HttpStatus.CONFLICT, 'location_name_taken', 'There is already a location by that name.');
      throw err;
    }
  }

  /** A location stops being used — only once nothing is there and nothing is on its way to or from it. */
  async archiveLocation(actor: User, spaceId: string, locationId: string): Promise<LocationView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [l] = await this.db
      .select()
      .from(stockLocations)
      .where(and(eq(stockLocations.id, locationId), eq(stockLocations.spaceId, spaceId)));
    if (!l) throw new AppError(HttpStatus.NOT_FOUND, 'location_not_found', 'No such location in this business.');
    if (l.isDefault) throw new AppError(HttpStatus.CONFLICT, 'default_location', 'The main location stays in use.');
    const { at } = await locationStock(this.db, spaceId);
    const holding = [...at.values()].some((m) => (m.get(locationId) ?? 0n) !== 0n);
    const moving = await this.db
      .select({ id: stockTransfers.id })
      .from(stockTransfers)
      .where(and(eq(stockTransfers.spaceId, spaceId), eq(stockTransfers.state, 'in_transit'), inArray(stockTransfers.toLocationId, [locationId])));
    if (holding || moving.length) throw new AppError(HttpStatus.CONFLICT, 'location_not_empty', 'Move its stock out first, and receive what is on its way to it.');
    const [saved] = await this.db.update(stockLocations).set({ archivedAt: this.clock.now() }).where(eq(stockLocations.id, l.id)).returning();
    return { id: saved!.id, name: saved!.name, isDefault: false, archived: true };
  }

  /** FR-286: stock sent from one location to another — no value moves; until received it is in transit. */
  async send(actor: User, spaceId: string, idempotencyKey: string, input: { itemId: string; fromLocationId: string; toLocationId: string; quantity: string; sentOn?: string; note?: string }): Promise<TransferView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db
      .select()
      .from(stockTransfers)
      .where(and(eq(stockTransfers.spaceId, spaceId), eq(stockTransfers.idempotencyKey, idempotencyKey)));
    if (replay) return (await this.transferViews(spaceId, [replay.id]))[0]!;
    const quantityMilli = parseQuantity(input.quantity);
    if (quantityMilli === null) throw new AppError(HttpStatus.BAD_REQUEST, 'quantity_invalid', 'A quantity is positive, with at most three decimals.');
    if (input.fromLocationId === input.toLocationId) throw new AppError(HttpStatus.BAD_REQUEST, 'same_location', 'A transfer goes between two different locations.');
    const [from, to] = await Promise.all([this.location(spaceId, input.fromLocationId), this.location(spaceId, input.toLocationId)]);
    const [item] = await this.db
      .select()
      .from(items)
      .where(and(eq(items.id, input.itemId), eq(items.spaceId, spaceId)));
    if (!item || item.kind !== 'tracked') throw new AppError(HttpStatus.NOT_FOUND, 'item_not_found', 'No stocked item with this id in the business.');
    const today = this.today(space.timezone);
    const sentOn = input.sentOn ?? today;
    if (sentOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A transfer is sent today or before.');
    try {
      const id = await this.db.transaction(async (tx) => {
        await lockItems(tx, [item.id]);
        const there = await availableAt(tx, spaceId, item.id, from);
        if (quantityMilli > there) {
          throw new AppError(HttpStatus.CONFLICT, 'insufficient_stock_at_location', 'There is not that much at that location.', { itemId: item.id, name: item.name, atLocation: formatQuantity(there) });
        }
        const [t] = await tx
          .insert(stockTransfers)
          .values({ spaceId, itemId: item.id, fromLocationId: from, toLocationId: to, quantityMilli, sentOn, note: input.note?.trim() || null, actorUserId: actor.id, idempotencyKey, createdAt: this.clock.now() })
          .returning({ id: stockTransfers.id });
        return t!.id;
      });
      return (await this.transferViews(spaceId, [id]))[0]!;
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err)) return this.send(actor, spaceId, idempotencyKey, input);
      throw err;
    }
  }

  /** FR-286: the transfer arrives — the stock is now at the other end, at the same value it left with. */
  async receive(actor: User, spaceId: string, transferId: string, receivedOn?: string): Promise<TransferView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const [t] = await this.db
      .select()
      .from(stockTransfers)
      .where(and(eq(stockTransfers.id, transferId), eq(stockTransfers.spaceId, spaceId)));
    if (!t) throw new AppError(HttpStatus.NOT_FOUND, 'transfer_not_found', 'No such transfer in this business.');
    if (t.state === 'received') throw new AppError(HttpStatus.CONFLICT, 'transfer_received', 'This transfer has already arrived.');
    const on = receivedOn ?? this.today(space.timezone);
    if (on < t.sentOn) throw new AppError(HttpStatus.BAD_REQUEST, 'received_before_sent', 'It cannot arrive before it was sent.');
    if (on > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'It is received today or before.');
    const [saved] = await this.db
      .update(stockTransfers)
      .set({ state: 'received', receivedOn: on, receivedBy: actor.id })
      .where(and(eq(stockTransfers.id, t.id), eq(stockTransfers.state, 'in_transit')))
      .returning({ id: stockTransfers.id });
    if (!saved) throw new AppError(HttpStatus.CONFLICT, 'transfer_received', 'This transfer has already arrived.');
    return (await this.transferViews(spaceId, [t.id]))[0]!;
  }

  /**
   * FR-287: a count of a location. Each line's variance is worked out against what the books hold there
   * now; a line that agrees is matched, and every other one waits to be adjusted or carried with a reason.
   */
  async count(actor: User, spaceId: string, idempotencyKey: string, input: { locationId: string; countedOn?: string; lines: { itemId: string; counted: string }[] }): Promise<CountView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db
      .select()
      .from(stockCounts)
      .where(and(eq(stockCounts.spaceId, spaceId), eq(stockCounts.idempotencyKey, idempotencyKey)));
    if (replay) return (await this.countViews(spaceId, [replay.id]))[0]!;
    const locationId = await this.location(spaceId, input.locationId);
    const countedOn = input.countedOn ?? this.today(space.timezone);
    if (countedOn > this.today(space.timezone)) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A count is made today or before.');
    const ids = [...new Set(input.lines.map((l) => l.itemId))];
    if (ids.length !== input.lines.length) throw new AppError(HttpStatus.BAD_REQUEST, 'item_counted_twice', 'Count each item once.');
    const found = await this.db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.spaceId, spaceId), eq(items.kind, 'tracked'), inArray(items.id, ids)));
    if (found.length !== ids.length) throw new AppError(HttpStatus.BAD_REQUEST, 'item_not_found', 'One of those is not a stocked item of this business.');
    const counted = input.lines.map((l) => {
      const q = l.counted.trim() === '0' ? 0n : parseQuantity(l.counted);
      if (q === null) throw new AppError(HttpStatus.BAD_REQUEST, 'quantity_invalid', 'A counted quantity is zero or more, with at most three decimals.', { itemId: l.itemId });
      return { itemId: l.itemId, counted: q };
    });
    const id = await this.db.transaction(async (tx) => {
      await lockItems(tx, ids);
      const { at } = await locationStock(tx, spaceId, ids);
      const now = this.clock.now();
      const [c] = await tx.insert(stockCounts).values({ spaceId, locationId, countedOn, actorUserId: actor.id, idempotencyKey, createdAt: now }).returning({ id: stockCounts.id });
      await tx.insert(stockCountLines).values(
        counted.map((l) => {
          const expected = at.get(l.itemId)?.get(locationId) ?? 0n;
          const variance = l.counted - expected;
          return {
            spaceId,
            countId: c!.id,
            itemId: l.itemId,
            expectedMilli: expected < 0n ? 0n : expected,
            countedMilli: l.counted,
            varianceMilli: l.counted - (expected < 0n ? 0n : expected),
            resolution: variance === 0n ? ('matched' as const) : null,
            resolvedBy: variance === 0n ? actor.id : null,
            resolvedAt: variance === 0n ? now : null,
          };
        }),
      );
      return c!.id;
    });
    return (await this.countViews(spaceId, [id]))[0]!;
  }

  /**
   * FR-287: a counted variance is either brought into the books — an adjustment at that location, short
   * or found, with the count as its reason — or carried as it stands, with a reason in someone's words.
   */
  async resolve(actor: User, spaceId: string, countId: string, itemId: string, input: { action: 'adjust' | 'carry'; reason?: string }): Promise<CountView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [count] = await this.db
      .select()
      .from(stockCounts)
      .where(and(eq(stockCounts.id, countId), eq(stockCounts.spaceId, spaceId)));
    if (!count) throw new AppError(HttpStatus.NOT_FOUND, 'count_not_found', 'No such count in this business.');
    const [line] = await this.db
      .select()
      .from(stockCountLines)
      .where(and(eq(stockCountLines.countId, countId), eq(stockCountLines.itemId, itemId)));
    if (!line) throw new AppError(HttpStatus.NOT_FOUND, 'count_line_not_found', 'That item was not in this count.');
    if (line.resolution) throw new AppError(HttpStatus.CONFLICT, 'count_line_resolved', 'This line is already resolved.');
    if (input.action === 'carry') {
      if (!input.reason || input.reason.trim().length < 5) throw new AppError(HttpStatus.BAD_REQUEST, 'reason_required', 'Say why the difference stands.');
      await this.db
        .update(stockCountLines)
        .set({ resolution: 'carried', reason: input.reason.trim(), resolvedBy: actor.id, resolvedAt: this.clock.now() })
        .where(and(eq(stockCountLines.countId, countId), eq(stockCountLines.itemId, itemId)));
      return (await this.countViews(spaceId, [countId]))[0]!;
    }
    const key = `count:${countId}:${itemId}`;
    const short = line.varianceMilli < 0n;
    await this.inventory.adjust(actor, spaceId, itemId, key, {
      direction: short ? 'down' : 'up',
      quantity: formatQuantity(short ? -line.varianceMilli : line.varianceMilli),
      reason: 'count_correction',
      adjustedOn: count.countedOn,
      note: input.reason?.trim() || `Conteo del ${count.countedOn}`,
      locationId: count.locationId,
    });
    const [movement] = await this.db
      .select({ id: stockMovements.id })
      .from(stockMovements)
      .where(and(eq(stockMovements.spaceId, spaceId), eq(stockMovements.idempotencyKey, key)));
    await this.db
      .update(stockCountLines)
      .set({ resolution: 'adjusted', reason: input.reason?.trim() || null, adjustmentMovementId: movement!.id, resolvedBy: actor.id, resolvedAt: this.clock.now() })
      .where(and(eq(stockCountLines.countId, countId), eq(stockCountLines.itemId, itemId)));
    return (await this.countViews(spaceId, [countId]))[0]!;
  }

  private async transferViews(spaceId: string, ids?: string[]): Promise<TransferView[]> {
    const rows = await this.db
      .select({ t: stockTransfers, name: items.name, unit: items.unit })
      .from(stockTransfers)
      .innerJoin(items, eq(items.id, stockTransfers.itemId))
      .where(and(eq(stockTransfers.spaceId, spaceId), ...(ids ? [inArray(stockTransfers.id, ids)] : [])))
      .orderBy(desc(stockTransfers.state), desc(stockTransfers.sentOn), desc(stockTransfers.createdAt))
      .limit(50);
    return rows.map(({ t, name, unit }) => ({
      id: t.id,
      itemId: t.itemId,
      itemName: name,
      unit,
      fromLocationId: t.fromLocationId,
      toLocationId: t.toLocationId,
      quantity: formatQuantity(t.quantityMilli),
      state: t.state,
      sentOn: t.sentOn,
      receivedOn: t.receivedOn,
      note: t.note,
    }));
  }

  private async countViews(spaceId: string, ids?: string[]): Promise<CountView[]> {
    const counts = await this.db
      .select()
      .from(stockCounts)
      .where(and(eq(stockCounts.spaceId, spaceId), ...(ids ? [inArray(stockCounts.id, ids)] : [])))
      .orderBy(desc(stockCounts.countedOn), desc(stockCounts.createdAt))
      .limit(20);
    if (counts.length === 0) return [];
    const lines = await this.db
      .select({ l: stockCountLines, name: items.name, unit: items.unit })
      .from(stockCountLines)
      .innerJoin(items, eq(items.id, stockCountLines.itemId))
      .where(
        inArray(
          stockCountLines.countId,
          counts.map((c) => c.id),
        ),
      )
      .orderBy(asc(items.name));
    return counts.map((c) => {
      const mine = lines.filter((x) => x.l.countId === c.id);
      return {
        id: c.id,
        locationId: c.locationId,
        countedOn: c.countedOn,
        open: mine.some((x) => x.l.resolution === null),
        lines: mine.map(({ l, name, unit }) => ({
          itemId: l.itemId,
          itemName: name,
          unit,
          expected: formatQuantity(l.expectedMilli),
          counted: formatQuantity(l.countedMilli),
          variance: (l.varianceMilli < 0n ? '-' : '') + formatQuantity(l.varianceMilli < 0n ? -l.varianceMilli : l.varianceMilli),
          resolution: l.resolution,
          reason: l.reason,
        })),
      };
    });
  }

  private async location(spaceId: string, locationId: string): Promise<string> {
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
