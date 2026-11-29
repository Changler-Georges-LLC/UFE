import { type ItbisTreatment, taxIdCheckDigitOk } from '@ufe/shared';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import { accounts, Customer, customers, Item, items, journalEntries, journalLines, Sale, saleLines, salePayments, sales, SaleState, saleWriteOffs, stockMovements, User, WriteOffReason } from '../db/schema';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { RulesService } from '../rules/rules.service';
import { TaxProfileService } from '../tax-profile/tax-profile.service';
import { applyItbis, itbisAccount } from './itbis';
import { checkNcf, ncfOf, type NcfView } from './ncf';
import { SpacesService } from '../spaces/spaces.service';
import { costOutFor, LocationError, locationStock, lockItems, methodsFor, onHand, resolveLocation } from './stock';

export interface CustomerInput {
  name: string;
  taxId?: string;
  email?: string;
  phone?: string;
  address?: string;
  creditTermsDays?: number;
  note?: string;
}

export interface CustomerView {
  id: string;
  name: string;
  taxId: string | null;
  /** Whether the RNC or cédula check digit agrees; false for a number kept on the person's word. */
  taxIdCheckDigitOk: boolean | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  creditTermsDays: number;
  note: string | null;
  archived: boolean;
  /** What they still owe on open invoices. */
  openMinor: string;
  invoiceCount: number;
}

export interface SaleLineInput {
  description: string;
  /** Decimal, up to three places: "2", "1.5", "0.250". */
  quantity: string;
  unitPriceMinor: string;
  /** An income account; "Ventas" when not chosen. */
  revenueAccountId?: string;
  /** US-047: the item sold; a tracked one leaves stock at its average cost. */
  itemId?: string;
  /** Quick win: the line's ITBIS treatment. The price is net; the tax is added on top. */
  itbis?: ItbisTreatment;
}

export interface SaleInput {
  kind: 'cash' | 'credit';
  customerId?: string;
  reference?: string;
  soldOn?: string;
  /** Credit only; the customer's terms from the sale date when not given. */
  dueOn?: string;
  /** Cash only: where the money came in. */
  moneyAccountId?: string;
  note?: string;
  lines: SaleLineInput[];
  /** FR-285: where the goods leave from; the default location when not given. */
  locationId?: string;
}

export interface SaleView {
  id: string;
  kind: 'cash' | 'credit';
  customerId: string | null;
  customerName: string | null;
  reference: string;
  /** Quick win: when the reference is an NCF, its series and type. */
  ncf: NcfView | null;
  soldOn: string;
  dueOn: string | null;
  moneyAccountId: string | null;
  totalMinor: string;
  /** Quick win: the ITBIS within the total, and the rule set its rates came from. */
  itbisMinor: string;
  itbisRuleSetId: string | null;
  /** E16 / FR-178: the tax profile in force when ITBIS was charged; null when none was. */
  taxProfileId: string | null;
  /** What is still owed on it: the whole of a new invoice, nothing on a cash sale. */
  outstandingMinor: string;
  /** US-043: when the customer says they will pay, and how often that promise has moved. */
  promisedOn: string | null;
  promiseChanges: number;
  state: SaleState;
  note: string | null;
  /** US-042: money received against it, and any early-settlement discount, each its own amount. */
  payments: { id: string; paidOn: string; amountMinor: string; discountMinor: string; moneyAccountId: string; note: string | null }[];
  /** US-045 / AC-08.7: when it was written off, for how much, and why — kept in the history. */
  writeOff: { writtenOffOn: string; amountMinor: string; reason: WriteOffReason; note: string | null } | null;
  lines: { lineNo: number; description: string; quantity: string; unitPriceMinor: string; amountMinor: string; revenueAccountId: string; itemId: string | null; itbisTreatment: ItbisTreatment | null; itbisBp: number | null; itbisMinor: string }[];
  /** US-047 / FR-096: what the tracked goods sold cost, posted as its own entry; null when none were. */
  costOfGoodsMinor: string | null;
  createdAt: string;
}

export interface PaymentInput {
  /** What came in; everything still owed (less any discount) when absent. */
  amountMinor?: string;
  /** FR-094: an early-settlement discount granted with this payment — its own line. */
  discountMinor?: string;
  moneyAccountId: string;
  paidOn?: string;
  note?: string;
}

/** US-043 / FR-088: how far past its due date an invoice is. */
export const AGEING_BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'] as const;
export type AgeingBucket = (typeof AGEING_BUCKETS)[number];

/** The bucket for an invoice so many days past due — never moved by a promise date. */
export function bucketFor(daysPastDue: number): AgeingBucket {
  if (daysPastDue <= 0) return 'current';
  if (daysPastDue <= 30) return 'd1_30';
  if (daysPastDue <= 60) return 'd31_60';
  if (daysPastDue <= 90) return 'd61_90';
  return 'd90_plus';
}

export interface AgeingRow {
  saleId: string;
  reference: string;
  customerId: string;
  customerName: string;
  soldOn: string;
  dueOn: string;
  daysPastDue: number;
  bucket: AgeingBucket;
  outstandingMinor: string;
  /** AC-08.3: shown separately — a promise never improves the bucket. */
  promisedOn: string | null;
  promiseChanges: number;
  /** The promised date has come and gone with money still owed. */
  promiseBroken: boolean;
}

export interface Ageing {
  asOf: string;
  totals: Record<AgeingBucket, string> & { all: string };
  customers: { customerId: string; customerName: string; totals: Record<AgeingBucket, string> & { all: string } }[];
  invoices: AgeingRow[];
}

export interface SalesMonth {
  month: string;
  /** All revenue of the month, cash and credit alike. */
  revenueMinor: string;
  /** Revenue that came in as money. */
  cashMinor: string;
  /** Revenue invoiced on credit — owed, not yet money. */
  creditMinor: string;
  sales: SaleView[];
}

/** "1.5" → 1500 thousandths; null when it is not a positive quantity with at most three decimals. */
export function parseQuantity(text: string): bigint | null {
  const m = text.trim().match(/^(\d{1,9})(?:\.(\d{1,3}))?$/);
  if (!m) return null;
  const milli = BigInt(m[1]!) * 1000n + BigInt((m[2] ?? '').padEnd(3, '0'));
  return milli > 0n ? milli : null;
}

/** 1500 thousandths → "1.5". */
export function formatQuantity(milli: bigint): string {
  const sign = milli < 0n ? '-' : '';
  const abs = milli < 0n ? -milli : milli;
  const whole = abs / 1000n;
  const rest = (abs % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return sign + (rest ? `${whole}.${rest}` : whole.toString());
}

/** Quantity × price, to the minor unit, rounded half up — exact, without floating point. */
export function lineAmount(quantityMilli: bigint, unitPriceMinor: bigint): bigint {
  return (quantityMilli * unitPriceMinor + 500n) / 1000n;
}

const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/**
 * US-041 / FR-083, FR-085, FR-086. A business's sales: a credit sale is an invoice — revenue and a
 * receivable, no cash; a cash sale is revenue and cash, no receivable — so revenue and cash are never
 * confused. Customers carry their terms and their history.
 */
@Injectable()
export class SalesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
    private readonly rules: RulesService,
    private readonly taxProfiles: TaxProfileService,
  ) {}

  // -- Customers ----------------------------------------------------------------------------------

  async createCustomer(actor: User, spaceId: string, idempotencyKey: string, input: CustomerInput): Promise<CustomerView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db.select().from(customers).where(and(eq(customers.spaceId, spaceId), eq(customers.idempotencyKey, idempotencyKey)));
    if (replay) return (await this.customerViews([replay]))[0]!;
    try {
      const [row] = await this.db
        .insert(customers)
        .values({
          spaceId,
          name: input.name,
          taxId: input.taxId ?? null,
          email: input.email ?? null,
          phone: input.phone ?? null,
          address: input.address ?? null,
          creditTermsDays: input.creditTermsDays ?? 30,
          note: input.note ?? null,
          actorUserId: actor.id,
          idempotencyKey,
          createdAt: this.clock.now(),
        })
        .returning();
      return (await this.customerViews([row!]))[0]!;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db.select().from(customers).where(and(eq(customers.spaceId, spaceId), eq(customers.idempotencyKey, idempotencyKey)));
      return (await this.customerViews([winner!]))[0]!;
    }
  }

  async editCustomer(actor: User, spaceId: string, customerId: string, input: Partial<CustomerInput> & { archived?: boolean }): Promise<CustomerView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const customer = await this.customer(spaceId, customerId);
    const { archived, ...fields } = input;
    await this.db
      .update(customers)
      .set({ ...fields, ...(archived === undefined ? {} : { archivedAt: archived ? (customer.archivedAt ?? this.clock.now()) : null }) })
      .where(eq(customers.id, customer.id));
    return (await this.customerViews([await this.customer(spaceId, customerId)]))[0]!;
  }

  async listCustomers(userId: string, spaceId: string): Promise<CustomerView[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(customers).where(eq(customers.spaceId, spaceId)).orderBy(asc(customers.name));
    return (await this.customerViews(rows)).sort((a, b) => Number(a.archived) - Number(b.archived));
  }

  /** FR-083: a customer with their history — every sale to them, newest first. */
  async getCustomer(userId: string, spaceId: string, customerId: string): Promise<{ customer: CustomerView; sales: SaleView[] }> {
    await this.business(userId, spaceId, 'ledger.read');
    const customer = await this.customer(spaceId, customerId);
    const rows = await this.db
      .select()
      .from(sales)
      .where(and(eq(sales.spaceId, spaceId), eq(sales.customerId, customer.id)))
      .orderBy(desc(sales.soldOn), desc(sales.createdAt));
    return { customer: (await this.customerViews([customer]))[0]!, sales: await this.views(rows) };
  }

  // -- Sales --------------------------------------------------------------------------------------

  /**
   * AC-08.1: a credit sale posts Dr receivables · Cr revenue — cash unchanged. A cash sale posts
   * Dr the money account · Cr revenue — no receivable.
   */
  async record(actor: User, spaceId: string, idempotencyKey: string, input: SaleInput): Promise<SaleView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const today = this.today(space.timezone);
    const requestHash = hash(['sale', input]);
    const [replay] = await this.db.select().from(sales).where(and(eq(sales.spaceId, spaceId), eq(sales.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) {
        throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different sale.');
      }
      return (await this.views([replay]))[0]!;
    }
    // Quick win: a reference written as an NCF must be a well-formed one of a type a sale carries.
    if (input.reference) input = { ...input, reference: checkNcf(input.reference, 'sale') };
    const soldOn = input.soldOn ?? today;
    if (soldOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A sale is made today or before.');

    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const byKey = (key: string) => chart.find((a) => a.templateKey === key);
    const itemIds = [...new Set(input.lines.flatMap((l) => (l.itemId ? [l.itemId] : [])))];
    const itemRows = itemIds.length === 0 ? [] : await this.db.select().from(items).where(and(eq(items.spaceId, spaceId), inArray(items.id, itemIds)));
    const netLines = await Promise.all(
      input.lines.map(async (l, i) => {
        const quantityMilli = parseQuantity(l.quantity);
        if (quantityMilli === null) throw new AppError(HttpStatus.BAD_REQUEST, 'quantity_invalid', 'A quantity is positive, with at most three decimals.', { line: i + 1 });
        const revenue = l.revenueAccountId ? chart.find((a) => a.id === l.revenueAccountId) : byKey('sales');
        if (!revenue) return this.privacy.accountNotFound(actor.id, spaceId, l.revenueAccountId ?? '', 'sell', HttpStatus.BAD_REQUEST);
        if (revenue.type !== 'income' || revenue.isGroup || revenue.archivedAt) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'not_revenue_account', 'A sale goes to an income account.', { line: i + 1 });
        }
        const unitPriceMinor = BigInt(l.unitPriceMinor);
        let item: Item | null = null;
        if (l.itemId) {
          item = itemRows.find((x) => x.id === l.itemId) ?? null;
          if (!item) throw new AppError(HttpStatus.BAD_REQUEST, 'item_not_found', 'No item with this id in the business.', { line: i + 1 });
          if (item.archivedAt) throw new AppError(HttpStatus.BAD_REQUEST, 'item_archived', 'This item is no longer in use.', { line: i + 1 });
        }
        return {
          lineNo: i + 1,
          description: l.description,
          quantityMilli,
          unitPriceMinor,
          amountMinor: lineAmount(quantityMilli, unitPriceMinor),
          revenueAccountId: revenue.id,
          itemId: item?.id ?? null,
          tracked: item?.kind === 'tracked',
          treatment: l.itbis,
        };
      }),
    );
    // E16 / US-086: charging ITBIS is a calculation from the tax profile — only with one confirmed and in
    // force on the sale date, and only if it says the business is registered for ITBIS (FR-176, FR-178).
    const charging = netLines.some((l) => l.treatment === 'general' || l.treatment === 'reduced');
    const profile = charging ? await this.taxProfiles.forCalculation(spaceId, soldOn) : null;
    if (profile && !profile.itbisRegistered) {
      throw new AppError(HttpStatus.CONFLICT, 'itbis_not_registered', 'Your tax profile says the business is not registered for ITBIS, so it does not charge it.', { effectiveFrom: profile.effectiveFrom });
    }
    // Quick win: the ITBIS on top of each line's net price, at the rates in force on the sale date.
    const taxed = await applyItbis(this.rules, soldOn, netLines);
    const lines = taxed.lines;
    // FR-096: what leaves stock, per tracked item.
    const out = new Map<string, bigint>();
    for (const l of lines) if (l.tracked) out.set(l.itemId!, (out.get(l.itemId!) ?? 0n) + l.quantityMilli);
    const costOfSales = byKey('cost_of_sales');
    const inventory = byKey('inventory');
    if (out.size > 0 && (!costOfSales || !inventory)) {
      throw new AppError(HttpStatus.CONFLICT, 'inventory_missing', 'This business has no inventory or cost-of-sales account.');
    }
    const net = lines.reduce((s, l) => s + l.amountMinor, 0n);
    if (net <= 0n) throw new AppError(HttpStatus.BAD_REQUEST, 'total_not_positive', 'A sale is worth something.');
    const total = net + taxed.itbisMinor;
    const itbisPayable = taxed.itbisMinor > 0n ? itbisAccount(chart, 'itbis_payable') : null;

    let customer: Customer | null = null;
    if (input.customerId) customer = await this.customer(spaceId, input.customerId);
    let debitAccountId: string;
    let dueOn: string | null = null;
    if (input.kind === 'credit') {
      if (!customer) throw new AppError(HttpStatus.BAD_REQUEST, 'customer_required', 'A sale on credit is to a customer.');
      if (customer.archivedAt) throw new AppError(HttpStatus.BAD_REQUEST, 'customer_archived', 'This customer is no longer in use.');
      if (input.moneyAccountId) throw new AppError(HttpStatus.BAD_REQUEST, 'money_not_allowed', 'A sale on credit brings in no money yet.');
      dueOn = input.dueOn ?? addDays(soldOn, customer.creditTermsDays);
      if (dueOn < soldOn) throw new AppError(HttpStatus.BAD_REQUEST, 'due_before_sale', 'An invoice falls due on or after its date.');
      const receivables = byKey('receivables');
      if (!receivables) throw new AppError(HttpStatus.CONFLICT, 'receivables_missing', 'This business has no receivables account.');
      debitAccountId = receivables.id;
    } else {
      if (input.dueOn) throw new AppError(HttpStatus.BAD_REQUEST, 'due_not_allowed', 'A cash sale is paid when it is made.');
      if (!input.moneyAccountId) throw new AppError(HttpStatus.BAD_REQUEST, 'money_account_required', 'Say where the money came in.');
      const money = chart.find((a) => a.id === input.moneyAccountId);
      if (!money) return this.privacy.accountNotFound(actor.id, spaceId, input.moneyAccountId, 'sell', HttpStatus.BAD_REQUEST);
      if (!money.moneyKind || money.moneyKind === 'credit_card' || money.archivedAt) {
        throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'Money from a sale comes into cash or a bank account.');
      }
      debitAccountId = money.id;
    }

    // Revenue lines grouped by account, so the entry stays short however many items are sold.
    const credits = new Map<string, bigint>();
    for (const l of lines) credits.set(l.revenueAccountId, (credits.get(l.revenueAccountId) ?? 0n) + l.amountMinor);
    // The tax is not the business's income: it is owed to the DGII.
    if (itbisPayable) credits.set(itbisPayable, taxed.itbisMinor);

    for (let attempt = 0; ; attempt++) {
      try {
        const id = await this.db.transaction(async (tx) => {
          const reference = input.reference ?? (await this.nextReference(tx, spaceId, input.kind));
          const [entry] = await tx
            .insert(journalEntries)
            .values({
              spaceId,
              entryDate: soldOn,
              description: input.kind === 'credit' ? `Factura ${reference} · ${customer!.name}` : `Venta de contado ${reference}${customer ? ` · ${customer.name}` : ''}`,
              currency: space.functionalCurrency,
              source: 'manual',
              idempotencyKey: `${idempotencyKey}:sale`,
              requestHash,
              actorUserId: actor.id,
              createdAt: this.clock.now(),
            })
            .returning({ id: journalEntries.id });
          await tx.insert(journalLines).values([
            { entryId: entry!.id, lineNo: 1, accountId: debitAccountId, direction: 'debit', amountMinor: total },
            ...[...credits.entries()].map(([accountId, amount], i) => ({ entryId: entry!.id, lineNo: i + 2, accountId, direction: 'credit' as const, amountMinor: amount })),
          ]);
          const [sale] = await tx
            .insert(sales)
            .values({
              spaceId,
              kind: input.kind,
              customerId: customer?.id ?? null,
              reference,
              soldOn,
              dueOn,
              moneyAccountId: input.kind === 'cash' ? debitAccountId : null,
              totalMinor: total,
              itbisMinor: taxed.itbisMinor,
              itbisRuleSetId: taxed.ruleSetId,
              taxProfileId: profile?.id ?? null,
              state: input.kind === 'cash' ? 'paid' : 'open',
              note: input.note ?? null,
              entryId: entry!.id,
              actorUserId: actor.id,
              idempotencyKey,
              requestHash,
              createdAt: this.clock.now(),
            })
            .returning({ id: sales.id });
          await tx.insert(saleLines).values(lines.map(({ tracked: _, ...l }) => ({ saleId: sale!.id, ...l })));
          if (out.size > 0) await this.costOfGoods(tx, { spaceId, space, actor, idempotencyKey, requestHash, soldOn, reference, saleId: sale!.id, saleEntryId: entry!.id, out, costOfSales: costOfSales!.id, inventory: inventory!.id, names: itemRows, locationId: input.locationId });
          return sale!.id;
        });
        return this.get(actor.id, spaceId, id);
      } catch (err) {
        if (isUniqueViolation(err)) {
          const [winner] = await this.db.select().from(sales).where(and(eq(sales.spaceId, spaceId), eq(sales.idempotencyKey, idempotencyKey)));
          if (winner) {
            if (winner.requestHash === requestHash) return (await this.views([winner]))[0]!;
            throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different sale.');
          }
          if (input.reference) throw new AppError(HttpStatus.CONFLICT, 'reference_taken', 'Another sale already has this reference.', { reference: input.reference });
          // Two numbered at once: try the next number.
          if (attempt < 3) continue;
        }
        throw dbRefusal(err) ?? err;
      }
    }
  }

  /**
   * US-047 / FR-096, RCP-22: the second entry of a sale of tracked goods — Dr cost of sales ·
   * Cr inventory at weighted average cost — with the stock leaving as movements linked to the sale.
   * Stock never goes below zero.
   */
  private async costOfGoods(
    tx: Parameters<Parameters<Database['transaction']>[0]>[0],
    c: {
      spaceId: string;
      space: { functionalCurrency: string };
      actor: User;
      idempotencyKey: string;
      requestHash: string;
      soldOn: string;
      reference: string;
      saleId: string;
      saleEntryId: string;
      out: Map<string, bigint>;
      costOfSales: string;
      inventory: string;
      names: Item[];
      locationId?: string;
    },
  ): Promise<void> {
    const ids = [...c.out.keys()];
    await lockItems(tx, ids);
    let locationId: string;
    try {
      locationId = await resolveLocation(tx, c.spaceId, c.locationId);
    } catch (err) {
      if (err instanceof LocationError) throw new AppError(HttpStatus.BAD_REQUEST, 'location_not_found', 'No such location in use in this business.');
      throw err;
    }
    const stock = await onHand(tx, ids);
    // US-122: each item costed by its class's valuation method.
    const methods = await methodsFor(tx, ids);
    const costs = new Map<string, bigint>();
    for (const [itemId, quantityMilli] of c.out) {
      const have = stock.get(itemId)!;
      if (quantityMilli > have.quantityMilli) {
        const item = c.names.find((x) => x.id === itemId)!;
        throw new AppError(HttpStatus.CONFLICT, 'insufficient_stock', 'There is not that much of this item in stock.', {
          itemId,
          name: item.name,
          onHand: formatQuantity(have.quantityMilli),
        });
      }
      costs.set(itemId, await costOutFor(tx, itemId, methods.get(itemId)!, have, quantityMilli));
    }
    // FR-285: goods leave from a place, and no more can leave than is there.
    const { at } = await locationStock(tx, c.spaceId, ids);
    for (const [itemId, quantityMilli] of c.out) {
      const there = at.get(itemId)?.get(locationId) ?? 0n;
      if (quantityMilli > there) {
        const item = c.names.find((x) => x.id === itemId)!;
        throw new AppError(HttpStatus.CONFLICT, 'insufficient_stock_at_location', 'There is not that much of this item at that location.', { itemId, name: item.name, atLocation: formatQuantity(there) });
      }
    }
    const total = [...costs.values()].reduce((s, v) => s + v, 0n);
    let entryId = c.saleEntryId;
    if (total > 0n) {
      const [entry] = await tx
        .insert(journalEntries)
        .values({
          spaceId: c.spaceId,
          entryDate: c.soldOn,
          description: `Costo de venta ${c.reference}`,
          currency: c.space.functionalCurrency,
          source: 'manual',
          idempotencyKey: `${c.idempotencyKey}:cogs`,
          requestHash: c.requestHash,
          actorUserId: c.actor.id,
          createdAt: this.clock.now(),
        })
        .returning({ id: journalEntries.id });
      entryId = entry!.id;
      await tx.insert(journalLines).values([
        { entryId, lineNo: 1, accountId: c.costOfSales, direction: 'debit', amountMinor: total },
        { entryId, lineNo: 2, accountId: c.inventory, direction: 'credit', amountMinor: total },
      ]);
      await tx.update(sales).set({ cogsEntryId: entryId }).where(eq(sales.id, c.saleId));
    }
    await tx.insert(stockMovements).values(
      [...c.out].map(([itemId, quantityMilli]) => ({
        spaceId: c.spaceId,
        itemId,
        kind: 'sale' as const,
        movedOn: c.soldOn,
        locationId,
        quantityMilli: -quantityMilli,
        valueMinor: -costs.get(itemId)!,
        saleId: c.saleId,
        entryId,
        actorUserId: c.actor.id,
        createdAt: this.clock.now(),
      })),
    );
  }

  /**
   * US-042 / FR-087, AC-08.2: money received against an invoice — Dr money · Cr receivables. It leaves
   * the invoice open with the exact remainder, or paid when nothing is left. An early-settlement
   * discount is its own line, Dr "Descuentos concedidos" (FR-094). Never more than is owed.
   */
  async pay(actor: User, spaceId: string, saleId: string, idempotencyKey: string, input: PaymentInput): Promise<SaleView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const today = this.today(space.timezone);
    const requestHash = hash(['payment', saleId, input]);
    const [replay] = await this.db.select().from(salePayments).where(and(eq(salePayments.spaceId, spaceId), eq(salePayments.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) {
        throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different payment.');
      }
      return this.get(actor.id, spaceId, replay.saleId);
    }
    const [sale] = await this.db.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.spaceId, spaceId)));
    if (!sale) throw new AppError(HttpStatus.NOT_FOUND, 'sale_not_found', 'No sale with this id in the space.');
    if (sale.kind !== 'credit') throw new AppError(HttpStatus.CONFLICT, 'not_an_invoice', 'A cash sale was paid when it was made.');
    const paidOn = input.paidOn ?? today;
    if (paidOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A payment is received today or before.');
    if (paidOn < sale.soldOn) throw new AppError(HttpStatus.BAD_REQUEST, 'paid_before_sale', 'A payment comes after the invoice.');
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const money = chart.find((a) => a.id === input.moneyAccountId);
    if (!money) return this.privacy.accountNotFound(actor.id, spaceId, input.moneyAccountId, 'collect', HttpStatus.BAD_REQUEST);
    if (!money.moneyKind || money.moneyKind === 'credit_card' || money.archivedAt) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A payment comes into cash or a bank account.');
    }
    const receivables = chart.find((a) => a.templateKey === 'receivables')!;
    const discounts = chart.find((a) => a.templateKey === 'sales_discounts');
    const discount = BigInt(input.discountMinor ?? '0');
    if (discount > 0n && !discounts) throw new AppError(HttpStatus.CONFLICT, 'discounts_missing', 'This business has no discounts account.');

    try {
      await this.db.transaction(async (tx) => {
        // Locking the invoice serialises its payments, so two can never both take the last of it.
        const [locked] = await tx.select().from(sales).where(eq(sales.id, sale.id)).for('update');
        if (locked!.state !== 'open' && locked!.state !== 'part_paid') {
          throw new AppError(HttpStatus.CONFLICT, 'invoice_closed', 'Nothing is owed on this invoice any more.', { state: locked!.state });
        }
        const owed = (await this.outstanding([locked!], tx)).get(sale.id) ?? 0n;
        const amount = input.amountMinor ? BigInt(input.amountMinor) : owed - discount;
        if (amount <= 0n) throw new AppError(HttpStatus.BAD_REQUEST, 'amount_not_positive', 'A payment brings in some money.');
        if (amount + discount > owed) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'exceeds_owed', 'More than is owed cannot be received.', { owedMinor: owed.toString() });
        }
        const [customer] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, sale.customerId!));
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: paidOn,
            description: `Cobro factura ${sale.reference} · ${customer?.name ?? ''}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:payment`,
            requestHash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: money.id, direction: 'debit', amountMinor: amount },
          ...(discount > 0n ? [{ entryId: entry!.id, lineNo: 2, accountId: discounts!.id, direction: 'debit' as const, amountMinor: discount }] : []),
          { entryId: entry!.id, lineNo: discount > 0n ? 3 : 2, accountId: receivables.id, direction: 'credit', amountMinor: amount + discount },
        ]);
        await tx.insert(salePayments).values({
          spaceId,
          saleId: sale.id,
          paidOn,
          amountMinor: amount,
          discountMinor: discount,
          moneyAccountId: money.id,
          note: input.note ?? null,
          entryId: entry!.id,
          actorUserId: actor.id,
          idempotencyKey,
          requestHash,
          createdAt: this.clock.now(),
        });
        await tx.update(sales).set({ state: amount + discount === owed ? 'paid' : 'part_paid' }).where(eq(sales.id, sale.id));
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db.select().from(salePayments).where(and(eq(salePayments.spaceId, spaceId), eq(salePayments.idempotencyKey, idempotencyKey)));
        if (winner?.requestHash === requestHash) return this.get(actor.id, spaceId, winner.saleId);
      }
      throw dbRefusal(err) ?? err;
    }
    return this.get(actor.id, spaceId, sale.id);
  }

  /**
   * US-043: the customer's word on when they will pay. Setting or moving it is counted, so a promise
   * moved three times reads as such; clearing it (null) is allowed. It never changes the ageing bucket.
   */
  async promise(actor: User, spaceId: string, saleId: string, promisedOn: string | null): Promise<SaleView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [sale] = await this.db.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.spaceId, spaceId)));
    if (!sale) throw new AppError(HttpStatus.NOT_FOUND, 'sale_not_found', 'No sale with this id in the space.');
    if (sale.kind !== 'credit') throw new AppError(HttpStatus.CONFLICT, 'not_an_invoice', 'A cash sale was paid when it was made.');
    if (sale.state !== 'open' && sale.state !== 'part_paid') {
      throw new AppError(HttpStatus.CONFLICT, 'invoice_closed', 'Nothing is owed on this invoice any more.', { state: sale.state });
    }
    if (promisedOn !== null && promisedOn < sale.soldOn) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'promise_before_sale', 'A promise to pay comes after the invoice.');
    }
    if (promisedOn !== sale.promisedOn) {
      await this.db
        .update(sales)
        .set({ promisedOn, promiseChanges: promisedOn === null ? sale.promiseChanges : sale.promiseChanges + 1 })
        .where(eq(sales.id, sale.id));
    }
    return this.get(actor.id, spaceId, sale.id);
  }

  /**
   * US-043 / FR-088, AC-08.3: who owes what, by how late — every invoice issued by `asOf` and still
   * owed on it (payments after it do not count), bucketed by days past its due date: current, 1–30,
   * 31–60, 61–90, 90+. A promise date is shown beside it and never moves it to a kinder bucket.
   */
  async ageing(userId: string, spaceId: string, asOf?: string): Promise<Ageing> {
    const space = await this.business(userId, spaceId, 'ledger.read');
    const today = this.today(space.timezone);
    const date = asOf ?? today;
    if (date > today) throw new AppError(HttpStatus.BAD_REQUEST, 'as_of_in_future', 'Ageing is of today or a day before.');
    const rows = await this.db
      .select()
      .from(sales)
      .where(and(eq(sales.spaceId, spaceId), eq(sales.kind, 'credit'), lte(sales.soldOn, date), inArray(sales.state, ['open', 'part_paid', 'paid', 'written_off'])))
      .orderBy(asc(sales.dueOn), asc(sales.reference));
    // US-045: a written-off invoice was still owed until the day it was written off.
    const writtenOff = new Map(
      (
        rows.length === 0
          ? []
          : await this.db
              .select({ saleId: saleWriteOffs.saleId, on: saleWriteOffs.writtenOffOn })
              .from(saleWriteOffs)
              .where(
                inArray(
                  saleWriteOffs.saleId,
                  rows.map((r) => r.id),
                ),
              )
      ).map((w) => [w.saleId, w.on]),
    );
    const paid =
      rows.length === 0
        ? []
        : await this.db
            .select({ saleId: salePayments.saleId, total: sql<string>`(sum(${salePayments.amountMinor}) + sum(${salePayments.discountMinor}))::text` })
            .from(salePayments)
            .where(
              and(
                inArray(
                  salePayments.saleId,
                  rows.map((r) => r.id),
                ),
                lte(salePayments.paidOn, date),
              ),
            )
            .groupBy(salePayments.saleId);
    const settled = new Map(paid.map((p) => [p.saleId, BigInt(p.total)]));
    const names = new Map(
      (
        await this.db
          .select({ id: customers.id, name: customers.name })
          .from(customers)
          .where(eq(customers.spaceId, spaceId))
      ).map((c) => [c.id, c.name]),
    );
    const invoices: AgeingRow[] = [];
    for (const r of rows) {
      const off = writtenOff.get(r.id);
      if (off && off <= date) continue;
      const owed = r.totalMinor - (settled.get(r.id) ?? 0n);
      if (owed <= 0n) continue;
      const daysPastDue = daysBetween(r.dueOn!, date);
      invoices.push({
        saleId: r.id,
        reference: r.reference,
        customerId: r.customerId!,
        customerName: names.get(r.customerId!) ?? '',
        soldOn: r.soldOn,
        dueOn: r.dueOn!,
        daysPastDue,
        bucket: bucketFor(daysPastDue),
        outstandingMinor: owed.toString(),
        promisedOn: r.promisedOn,
        promiseChanges: r.promiseChanges,
        promiseBroken: r.promisedOn !== null && r.promisedOn < date,
      });
    }
    const totalsOf = (list: AgeingRow[]) => {
      const t = Object.fromEntries(AGEING_BUCKETS.map((b) => [b, 0n])) as Record<AgeingBucket, bigint>;
      for (const i of list) t[i.bucket] += BigInt(i.outstandingMinor);
      const all = Object.values(t).reduce((s, v) => s + v, 0n);
      return { ...(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.toString()])) as Record<AgeingBucket, string>), all: all.toString() };
    };
    const byCustomer = [...new Set(invoices.map((i) => i.customerId))].map((id) => {
      const theirs = invoices.filter((i) => i.customerId === id);
      return { customerId: id, customerName: theirs[0]!.customerName, totals: totalsOf(theirs) };
    });
    // The latest-paying customers first: most in the oldest bucket, then most owed.
    const weight = (t: Record<AgeingBucket, string>) => AGEING_BUCKETS.map((b) => BigInt(t[b])).reverse();
    byCustomer.sort((a, b) => {
      const wa = weight(a.totals);
      const wb = weight(b.totals);
      for (let i = 0; i < wa.length; i++) if (wa[i] !== wb[i]) return wa[i]! > wb[i]! ? -1 : 1;
      return a.customerName.localeCompare(b.customerName);
    });
    return { asOf: date, totals: totalsOf(invoices), customers: byCustomer, invoices };
  }

  /**
   * US-045 / FR-090, AC-08.7: give up on an invoice, with a reason. What it still owed posts
   * Dr "Cuentas incobrables" · Cr receivables; it leaves every open list and stays in the history
   * with its reason. "Other" needs a note.
   */
  async writeOff(actor: User, spaceId: string, saleId: string, input: { reason: WriteOffReason; note?: string; writtenOffOn?: string }): Promise<SaleView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const today = this.today(space.timezone);
    const [sale] = await this.db.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.spaceId, spaceId)));
    if (!sale) throw new AppError(HttpStatus.NOT_FOUND, 'sale_not_found', 'No sale with this id in the space.');
    if (sale.kind !== 'credit') throw new AppError(HttpStatus.CONFLICT, 'not_an_invoice', 'A cash sale was paid when it was made.');
    if (input.reason === 'other' && !input.note?.trim()) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'note_required', 'Say why, when the reason is "other".');
    }
    const on = input.writtenOffOn ?? today;
    if (on > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A write-off is dated today or before.');
    if (on < sale.soldOn) throw new AppError(HttpStatus.BAD_REQUEST, 'before_sale', 'An invoice is written off after it was issued.');
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const receivables = chart.find((a) => a.templateKey === 'receivables')!;
    const badDebts = chart.find((a) => a.templateKey === 'bad_debts');
    if (!badDebts) throw new AppError(HttpStatus.CONFLICT, 'bad_debts_missing', 'This business has no bad-debts account.');
    try {
      await this.db.transaction(async (tx) => {
        const [locked] = await tx.select().from(sales).where(eq(sales.id, sale.id)).for('update');
        if (locked!.state !== 'open' && locked!.state !== 'part_paid') {
          throw new AppError(HttpStatus.CONFLICT, 'invoice_closed', 'Nothing is owed on this invoice any more.', { state: locked!.state });
        }
        const owed = (await this.outstanding([locked!], tx)).get(sale.id) ?? 0n;
        const [customer] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, sale.customerId!));
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: on,
            description: `Incobrable: factura ${sale.reference} · ${customer?.name ?? ''}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `write-off:${sale.id}`,
            requestHash: createHash('sha256').update(`${sale.id}:${owed}`).digest('hex'),
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: badDebts.id, direction: 'debit', amountMinor: owed },
          { entryId: entry!.id, lineNo: 2, accountId: receivables.id, direction: 'credit', amountMinor: owed },
        ]);
        await tx.insert(saleWriteOffs).values({
          spaceId,
          saleId: sale.id,
          writtenOffOn: on,
          amountMinor: owed,
          reason: input.reason,
          note: input.note?.trim() || null,
          entryId: entry!.id,
          actorUserId: actor.id,
          createdAt: this.clock.now(),
        });
        await tx.update(sales).set({ state: 'written_off' }).where(eq(sales.id, sale.id));
      });
    } catch (err) {
      throw dbRefusal(err) ?? err;
    }
    return this.get(actor.id, spaceId, sale.id);
  }

  async get(userId: string, spaceId: string, saleId: string): Promise<SaleView> {
    await this.business(userId, spaceId, 'ledger.read');
    const [row] = await this.db.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'sale_not_found', 'No sale with this id in the space.');
    return (await this.views([row]))[0]!;
  }

  /** US-041: a month of sales, with revenue split into what came in as money and what is owed. */
  async month(userId: string, spaceId: string, month?: string): Promise<SalesMonth> {
    const space = await this.business(userId, spaceId, 'ledger.read');
    const m = month ?? this.today(space.timezone).slice(0, 7);
    const [y, mo] = m.split('-').map(Number) as [number, number];
    const last = `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`;
    const rows = await this.db
      .select()
      .from(sales)
      .where(and(eq(sales.spaceId, spaceId), gte(sales.soldOn, `${m}-01`), lte(sales.soldOn, last)))
      .orderBy(desc(sales.soldOn), desc(sales.createdAt));
    const live = rows.filter((r) => r.state !== 'cancelled');
    const sum = (list: Sale[]) => list.reduce((s, r) => s + r.totalMinor, 0n);
    return {
      month: m,
      revenueMinor: sum(live).toString(),
      cashMinor: sum(live.filter((r) => r.kind === 'cash')).toString(),
      creditMinor: sum(live.filter((r) => r.kind === 'credit')).toString(),
      sales: await this.views(rows),
    };
  }

  /** Invoices still owed on — what available money counts as coming in (US-016). */
  async openInvoices(spaceId: string, dueBy?: string): Promise<SaleView[]> {
    const rows = await this.db
      .select()
      .from(sales)
      .where(
        and(
          eq(sales.spaceId, spaceId),
          eq(sales.kind, 'credit'),
          inArray(sales.state, ['open', 'part_paid']),
          ...(dueBy ? [lte(sales.dueOn, dueBy)] : []),
        ),
      )
      .orderBy(asc(sales.dueOn));
    return this.views(rows);
  }

  // ---------------------------------------------------------------------------------------------

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Sales and customers belong to a business.');
    return space;
  }

  private async customer(spaceId: string, id: string): Promise<Customer> {
    const [row] = await this.db.select().from(customers).where(and(eq(customers.id, id), eq(customers.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'customer_not_found', 'No customer with this id in the space.');
    return row;
  }

  /** F-000001, F-000002 … for invoices; R-000001 … for cash-sale receipts. */
  private async nextReference(tx: Pick<Database, 'select'>, spaceId: string, kind: 'cash' | 'credit'): Promise<string> {
    const prefix = kind === 'credit' ? 'F-' : 'R-';
    const [row] = await tx
      .select({ n: sql<string>`coalesce(max(substring(${sales.reference} from 3)::int), 0)::text` })
      .from(sales)
      .where(and(eq(sales.spaceId, spaceId), eq(sales.kind, kind), sql`${sales.reference} ~ ${`^${prefix}[0-9]{6}$`}`));
    return `${prefix}${String(Number(row?.n ?? 0) + 1).padStart(6, '0')}`;
  }

  /** What is still owed on each invoice: its total less what was paid and discounted (US-042). */
  async outstanding(rows: Sale[], db: Pick<Database, 'select'> = this.db): Promise<Map<string, bigint>> {
    const open = rows.filter((r) => r.kind === 'credit' && (r.state === 'open' || r.state === 'part_paid'));
    const paid =
      open.length === 0
        ? []
        : await db
            .select({
              saleId: salePayments.saleId,
              total: sql<string>`(sum(${salePayments.amountMinor}) + sum(${salePayments.discountMinor}))::text`,
            })
            .from(salePayments)
            .where(
              inArray(
                salePayments.saleId,
                open.map((r) => r.id),
              ),
            )
            .groupBy(salePayments.saleId);
    const settled = new Map(paid.map((p) => [p.saleId, BigInt(p.total)]));
    return new Map(rows.map((r) => [r.id, open.includes(r) ? r.totalMinor - (settled.get(r.id) ?? 0n) : 0n]));
  }

  private async customerViews(rows: Customer[]): Promise<CustomerView[]> {
    if (rows.length === 0) return [];
    const invoices = await this.db
      .select()
      .from(sales)
      .where(
        and(
          eq(sales.kind, 'credit'),
          inArray(
            sales.customerId,
            rows.map((r) => r.id),
          ),
        ),
      );
    const owed = await this.outstanding(invoices);
    return rows.map((c) => {
      const theirs = invoices.filter((i) => i.customerId === c.id);
      return {
        id: c.id,
        name: c.name,
        taxId: c.taxId,
        taxIdCheckDigitOk: c.taxId ? taxIdCheckDigitOk(c.taxId) : null,
        email: c.email,
        phone: c.phone,
        address: c.address,
        creditTermsDays: c.creditTermsDays,
        note: c.note,
        archived: c.archivedAt !== null,
        openMinor: theirs.reduce((s, i) => s + (owed.get(i.id) ?? 0n), 0n).toString(),
        invoiceCount: theirs.length,
      };
    });
  }

  private async views(rows: Sale[]): Promise<SaleView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [lines, people, owed, payments, writeOffs, movements] = await Promise.all([
      this.db.select().from(saleLines).where(inArray(saleLines.saleId, ids)).orderBy(asc(saleLines.lineNo)),
      this.db
        .select({ id: customers.id, name: customers.name })
        .from(customers)
        .where(
          inArray(
            customers.id,
            rows.flatMap((r) => (r.customerId ? [r.customerId] : [])).concat(['00000000-0000-0000-0000-000000000000']),
          ),
        ),
      this.outstanding(rows),
      this.db.select().from(salePayments).where(inArray(salePayments.saleId, ids)).orderBy(asc(salePayments.paidOn), asc(salePayments.createdAt)),
      this.db.select().from(saleWriteOffs).where(inArray(saleWriteOffs.saleId, ids)),
      this.db.select({ saleId: stockMovements.saleId, valueMinor: stockMovements.valueMinor }).from(stockMovements).where(inArray(stockMovements.saleId, ids)),
    ]);
    const cogs = new Map<string, bigint>();
    for (const m of movements) cogs.set(m.saleId!, (cogs.get(m.saleId!) ?? 0n) - m.valueMinor);
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      customerId: r.customerId,
      customerName: people.find((p) => p.id === r.customerId)?.name ?? null,
      reference: r.reference,
      ncf: ncfOf(r.reference),
      soldOn: r.soldOn,
      dueOn: r.dueOn,
      moneyAccountId: r.moneyAccountId,
      totalMinor: r.totalMinor.toString(),
      itbisMinor: r.itbisMinor.toString(),
      itbisRuleSetId: r.itbisRuleSetId,
      taxProfileId: r.taxProfileId,
      outstandingMinor: (owed.get(r.id) ?? 0n).toString(),
      promisedOn: r.promisedOn,
      promiseChanges: r.promiseChanges,
      state: r.state,
      note: r.note,
      writeOff: (() => {
        const w = writeOffs.find((x) => x.saleId === r.id);
        return w ? { writtenOffOn: w.writtenOffOn, amountMinor: w.amountMinor.toString(), reason: w.reason, note: w.note } : null;
      })(),
      payments: payments
        .filter((p) => p.saleId === r.id)
        .map((p) => ({ id: p.id, paidOn: p.paidOn, amountMinor: p.amountMinor.toString(), discountMinor: p.discountMinor.toString(), moneyAccountId: p.moneyAccountId, note: p.note })),
      lines: lines
        .filter((l) => l.saleId === r.id)
        .map((l) => ({
          lineNo: l.lineNo,
          description: l.description,
          quantity: formatQuantity(l.quantityMilli),
          unitPriceMinor: l.unitPriceMinor.toString(),
          amountMinor: l.amountMinor.toString(),
          revenueAccountId: l.revenueAccountId,
          itemId: l.itemId,
          itbisTreatment: l.itbisTreatment,
          itbisBp: l.itbisBp,
          itbisMinor: l.itbisMinor.toString(),
        })),
      costOfGoodsMinor: cogs.has(r.id) ? cogs.get(r.id)!.toString() : null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}

/** Whole days from `from` to `to` (positive when `to` is later). */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
