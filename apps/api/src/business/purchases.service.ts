import { type ItbisTreatment, taxIdCheckDigitOk } from '@ufe/shared';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { Privacy } from '../db/privacy';
import { accounts, billPayments, BillState, items, journalEntries, journalLines, stockMovements, Supplier, SupplierBill, supplierBillLines, supplierBills, suppliers, User } from '../db/schema';
import { dbRefusal, isUniqueViolation } from '../ledger/ledger.service';
import { RulesService } from '../rules/rules.service';
import { applyItbis, itbisAccount } from './itbis';
import { checkNcf, ncfOf, type NcfView } from './ncf';
import { SpacesService } from '../spaces/spaces.service';
import { formatQuantity, parseQuantity } from './sales.service';
import { lockItems } from './stock';

export interface SupplierInput {
  name: string;
  taxId?: string;
  email?: string;
  phone?: string;
  address?: string;
  paymentTermsDays?: number;
  note?: string;
}

export interface SupplierView {
  id: string;
  name: string;
  taxId: string | null;
  /** Whether the RNC or cédula check digit agrees; false for a number kept on the person's word. */
  taxIdCheckDigitOk: boolean | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  paymentTermsDays: number;
  note: string | null;
  archived: boolean;
  /** What the business still owes them on open bills. */
  owedMinor: string;
  billCount: number;
}

export interface BillInput {
  supplierId: string;
  reference?: string;
  billedOn?: string;
  /** The supplier's terms from the bill date when not given. */
  dueOn?: string;
  note?: string;
  /** US-047 / RCP-21: a line with an item and a quantity is stock bought, capitalised to inventory. */
  /** Quick win: each line's amount is net; its ITBIS treatment adds the tax on top. */
  lines: { description: string; amountMinor: string; expenseAccountId?: string; itemId?: string; quantity?: string; itbis?: ItbisTreatment }[];
}

export interface BillView {
  id: string;
  supplierId: string;
  supplierName: string;
  reference: string | null;
  /** Quick win: when the reference is an NCF, its series and type. */
  ncf: NcfView | null;
  billedOn: string;
  dueOn: string;
  totalMinor: string;
  /** Quick win: the ITBIS within the total (adelantado, set against what sales collect), and the rule set its rates came from. */
  itbisMinor: string;
  itbisRuleSetId: string | null;
  /** What is still owed on it: the total less what was paid. */
  outstandingMinor: string;
  state: BillState;
  note: string | null;
  lines: { lineNo: number; description: string; amountMinor: string; expenseAccountId: string; itemId: string | null; quantity: string | null; itbisTreatment: ItbisTreatment | null; itbisBp: number | null; itbisMinor: string }[];
  payments: { id: string; paidOn: string; amountMinor: string; moneyAccountId: string; note: string | null }[];
  createdAt: string;
}

export interface BillPaymentInput {
  /** Everything still owed when absent. */
  amountMinor?: string;
  moneyAccountId: string;
  paidOn?: string;
  note?: string;
}

export interface PurchasesMonth {
  month: string;
  /** Everything billed in the month — the expense, whether paid or not. */
  billedMinor: string;
  /** What was paid to suppliers in the month, for any bill. */
  paidMinor: string;
  bills: BillView[];
}

const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/**
 * US-044 / FR-084, FR-089, AC-08.4. A business's purchases on credit: a supplier bill posts the
 * expense and a payable with no cash effect; paying it later is its own operation that reduces both
 * cash and the payable — an expense and a payment are separate events.
 */
@Injectable()
export class PurchasesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly privacy: Privacy,
    private readonly rules: RulesService,
  ) {}

  // -- Suppliers ----------------------------------------------------------------------------------

  async createSupplier(actor: User, spaceId: string, idempotencyKey: string, input: SupplierInput): Promise<SupplierView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const [replay] = await this.db.select().from(suppliers).where(and(eq(suppliers.spaceId, spaceId), eq(suppliers.idempotencyKey, idempotencyKey)));
    if (replay) return (await this.supplierViews([replay]))[0]!;
    try {
      const [row] = await this.db
        .insert(suppliers)
        .values({
          spaceId,
          name: input.name,
          taxId: input.taxId ?? null,
          email: input.email ?? null,
          phone: input.phone ?? null,
          address: input.address ?? null,
          paymentTermsDays: input.paymentTermsDays ?? 30,
          note: input.note ?? null,
          actorUserId: actor.id,
          idempotencyKey,
          createdAt: this.clock.now(),
        })
        .returning();
      return (await this.supplierViews([row!]))[0]!;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [winner] = await this.db.select().from(suppliers).where(and(eq(suppliers.spaceId, spaceId), eq(suppliers.idempotencyKey, idempotencyKey)));
      return (await this.supplierViews([winner!]))[0]!;
    }
  }

  async editSupplier(actor: User, spaceId: string, supplierId: string, input: Partial<SupplierInput> & { archived?: boolean }): Promise<SupplierView> {
    await this.business(actor.id, spaceId, 'ledger.post');
    const supplier = await this.supplier(spaceId, supplierId);
    const { archived, ...fields } = input;
    await this.db
      .update(suppliers)
      .set({ ...fields, ...(archived === undefined ? {} : { archivedAt: archived ? (supplier.archivedAt ?? this.clock.now()) : null }) })
      .where(eq(suppliers.id, supplier.id));
    return (await this.supplierViews([await this.supplier(spaceId, supplierId)]))[0]!;
  }

  async listSuppliers(userId: string, spaceId: string): Promise<SupplierView[]> {
    await this.business(userId, spaceId, 'ledger.read');
    const rows = await this.db.select().from(suppliers).where(eq(suppliers.spaceId, spaceId)).orderBy(asc(suppliers.name));
    return (await this.supplierViews(rows)).sort((a, b) => Number(a.archived) - Number(b.archived));
  }

  /** FR-084: a supplier with their history — every bill, newest first. */
  async getSupplier(userId: string, spaceId: string, supplierId: string): Promise<{ supplier: SupplierView; bills: BillView[] }> {
    await this.business(userId, spaceId, 'ledger.read');
    const supplier = await this.supplier(spaceId, supplierId);
    const rows = await this.db
      .select()
      .from(supplierBills)
      .where(and(eq(supplierBills.spaceId, spaceId), eq(supplierBills.supplierId, supplier.id)))
      .orderBy(desc(supplierBills.billedOn), desc(supplierBills.createdAt));
    return { supplier: (await this.supplierViews([supplier]))[0]!, bills: await this.views(rows) };
  }

  // -- Bills --------------------------------------------------------------------------------------

  /** AC-08.4: Dr the expense · Cr payables. Cash is unchanged until the bill is paid. */
  async record(actor: User, spaceId: string, idempotencyKey: string, input: BillInput): Promise<BillView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const today = this.today(space.timezone);
    const requestHash = hash(['bill', input]);
    const [replay] = await this.db.select().from(supplierBills).where(and(eq(supplierBills.spaceId, spaceId), eq(supplierBills.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) {
        throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different bill.');
      }
      return (await this.views([replay]))[0]!;
    }
    // Quick win: a reference written as an NCF must be a well-formed one of a type a bill carries.
    if (input.reference) input = { ...input, reference: checkNcf(input.reference, 'bill') };
    const supplier = await this.supplier(spaceId, input.supplierId);
    if (supplier.archivedAt) throw new AppError(HttpStatus.BAD_REQUEST, 'supplier_archived', 'This supplier is no longer in use.');
    const billedOn = input.billedOn ?? today;
    if (billedOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A bill is received today or before.');
    const dueOn = input.dueOn ?? addDays(billedOn, supplier.paymentTermsDays);
    if (dueOn < billedOn) throw new AppError(HttpStatus.BAD_REQUEST, 'due_before_bill', 'A bill falls due on or after its date.');

    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const payables = chart.find((a) => a.templateKey === 'payables');
    if (!payables) throw new AppError(HttpStatus.CONFLICT, 'payables_missing', 'This business has no payables account.');
    const fallback = chart.find((a) => a.templateKey === 'other_expense');
    const inventory = chart.find((a) => a.templateKey === 'inventory');
    const itemIds = [...new Set(input.lines.flatMap((l) => (l.itemId ? [l.itemId] : [])))];
    const itemRows = itemIds.length === 0 ? [] : await this.db.select().from(items).where(and(eq(items.spaceId, spaceId), inArray(items.id, itemIds)));
    const netLines = await Promise.all(
      input.lines.map(async (l, i) => {
        if (l.itemId) {
          const item = itemRows.find((x) => x.id === l.itemId);
          if (!item) throw new AppError(HttpStatus.BAD_REQUEST, 'item_not_found', 'No item with this id in the business.', { line: i + 1 });
          if (item.kind !== 'tracked') throw new AppError(HttpStatus.BAD_REQUEST, 'item_not_tracked', 'A service-only item has no stock to buy.', { line: i + 1 });
          if (item.archivedAt) throw new AppError(HttpStatus.BAD_REQUEST, 'item_archived', 'This item is no longer in use.', { line: i + 1 });
          if (l.expenseAccountId) throw new AppError(HttpStatus.BAD_REQUEST, 'item_or_expense', 'Stock goes to inventory, not to an expense.', { line: i + 1 });
          const quantityMilli = l.quantity === undefined ? null : parseQuantity(l.quantity);
          if (quantityMilli === null) throw new AppError(HttpStatus.BAD_REQUEST, 'quantity_invalid', 'Stock bought has a quantity.', { line: i + 1 });
          if (!inventory) throw new AppError(HttpStatus.CONFLICT, 'inventory_missing', 'This business has no inventory account.');
          return { lineNo: i + 1, description: l.description, amountMinor: BigInt(l.amountMinor), expenseAccountId: inventory.id, itemId: item.id, quantityMilli, treatment: l.itbis };
        }
        if (l.quantity !== undefined) throw new AppError(HttpStatus.BAD_REQUEST, 'quantity_without_item', 'Only stock bought has a quantity.', { line: i + 1 });
        const account = l.expenseAccountId ? chart.find((a) => a.id === l.expenseAccountId) : fallback;
        if (!account) return this.privacy.accountNotFound(actor.id, spaceId, l.expenseAccountId ?? '', 'bill', HttpStatus.BAD_REQUEST);
        if (account.type !== 'expense' || account.isGroup || account.archivedAt) {
          throw new AppError(HttpStatus.BAD_REQUEST, 'not_expense_account', 'A bill line goes to an expense category.', { line: i + 1 });
        }
        return { lineNo: i + 1, description: l.description, amountMinor: BigInt(l.amountMinor), expenseAccountId: account.id, itemId: null, quantityMilli: null, treatment: l.itbis };
      }),
    );
    // Quick win: the ITBIS on top of each line's net amount, at the rates in force on the bill date.
    const taxed = await applyItbis(this.rules, billedOn, netLines);
    const lines = taxed.lines;
    const total = lines.reduce((s, l) => s + l.amountMinor, 0n) + taxed.itbisMinor;
    const debits = new Map<string, bigint>();
    for (const l of lines) debits.set(l.expenseAccountId, (debits.get(l.expenseAccountId) ?? 0n) + l.amountMinor);
    // ITBIS paid to a supplier is not a cost: it is set against the ITBIS the business collects.
    if (taxed.itbisMinor > 0n) debits.set(itbisAccount(chart, 'itbis_receivable'), taxed.itbisMinor);

    try {
      const id = await this.db.transaction(async (tx) => {
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: billedOn,
            description: `Factura de ${supplier.name}${input.reference ? ` ${input.reference}` : ''}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:bill`,
            requestHash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          ...[...debits.entries()].map(([accountId, amount], i) => ({ entryId: entry!.id, lineNo: i + 1, accountId, direction: 'debit' as const, amountMinor: amount })),
          { entryId: entry!.id, lineNo: debits.size + 1, accountId: payables.id, direction: 'credit', amountMinor: total },
        ]);
        const [bill] = await tx
          .insert(supplierBills)
          .values({
            spaceId,
            supplierId: supplier.id,
            reference: input.reference ?? null,
            billedOn,
            dueOn,
            totalMinor: total,
            itbisMinor: taxed.itbisMinor,
            itbisRuleSetId: taxed.ruleSetId,
            state: 'open',
            note: input.note ?? null,
            entryId: entry!.id,
            actorUserId: actor.id,
            idempotencyKey,
            requestHash,
            createdAt: this.clock.now(),
          })
          .returning({ id: supplierBills.id });
        await tx.insert(supplierBillLines).values(lines.map((l) => ({ billId: bill!.id, ...l })));
        // RCP-21: stock in at what the supplier charged for it.
        const stocked = lines.filter((l) => l.itemId !== null);
        if (stocked.length > 0) {
          await lockItems(tx, [...new Set(stocked.map((l) => l.itemId!))]);
          await tx.insert(stockMovements).values(
            stocked.map((l) => ({
              spaceId,
              itemId: l.itemId!,
              kind: 'purchase' as const,
              movedOn: billedOn,
              quantityMilli: l.quantityMilli!,
              valueMinor: l.amountMinor,
              billId: bill!.id,
              entryId: entry!.id,
              actorUserId: actor.id,
              createdAt: this.clock.now(),
            })),
          );
        }
        return bill!.id;
      });
      return this.get(actor.id, spaceId, id);
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db.select().from(supplierBills).where(and(eq(supplierBills.spaceId, spaceId), eq(supplierBills.idempotencyKey, idempotencyKey)));
        if (winner) {
          if (winner.requestHash === requestHash) return (await this.views([winner]))[0]!;
          throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different bill.');
        }
        throw new AppError(HttpStatus.CONFLICT, 'reference_taken', 'This supplier already has a bill with this reference.', { reference: input.reference });
      }
      throw dbRefusal(err) ?? err;
    }
  }

  /** FR-089: paying a bill — Dr payables · Cr money — in part or in full; never more than owed. */
  async pay(actor: User, spaceId: string, billId: string, idempotencyKey: string, input: BillPaymentInput): Promise<BillView> {
    const space = await this.business(actor.id, spaceId, 'ledger.post');
    const today = this.today(space.timezone);
    const requestHash = hash(['bill-payment', billId, input]);
    const [replay] = await this.db.select().from(billPayments).where(and(eq(billPayments.spaceId, spaceId), eq(billPayments.idempotencyKey, idempotencyKey)));
    if (replay) {
      if (replay.requestHash !== requestHash) {
        throw new AppError(HttpStatus.CONFLICT, 'idempotency_key_reused', 'This idempotency key was already used for a different payment.');
      }
      return this.get(actor.id, spaceId, replay.billId);
    }
    const bill = await this.bill(spaceId, billId);
    const paidOn = input.paidOn ?? today;
    if (paidOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'A payment is made today or before.');
    if (paidOn < bill.billedOn) throw new AppError(HttpStatus.BAD_REQUEST, 'paid_before_bill', 'A payment comes after the bill.');
    const chart = await this.db.select().from(accounts).where(eq(accounts.spaceId, spaceId));
    const money = chart.find((a) => a.id === input.moneyAccountId);
    if (!money) return this.privacy.accountNotFound(actor.id, spaceId, input.moneyAccountId, 'pay_bill', HttpStatus.BAD_REQUEST);
    if (!money.moneyKind || money.archivedAt) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_money', 'A bill is paid from cash, a bank or a card.');
    const payables = chart.find((a) => a.templateKey === 'payables')!;
    try {
      await this.db.transaction(async (tx) => {
        const [locked] = await tx.select().from(supplierBills).where(eq(supplierBills.id, bill.id)).for('update');
        if (locked!.state !== 'open' && locked!.state !== 'part_paid') {
          throw new AppError(HttpStatus.CONFLICT, 'bill_closed', 'Nothing is owed on this bill any more.', { state: locked!.state });
        }
        const owed = (await this.outstanding([locked!], tx)).get(bill.id) ?? 0n;
        const amount = input.amountMinor ? BigInt(input.amountMinor) : owed;
        if (amount > owed) throw new AppError(HttpStatus.BAD_REQUEST, 'exceeds_owed', 'More than is owed cannot be paid.', { owedMinor: owed.toString() });
        const [supplier] = await tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, bill.supplierId));
        const [entry] = await tx
          .insert(journalEntries)
          .values({
            spaceId,
            entryDate: paidOn,
            description: `Pago a ${supplier!.name}${bill.reference ? ` · ${bill.reference}` : ''}`,
            currency: space.functionalCurrency,
            source: 'manual',
            idempotencyKey: `${idempotencyKey}:bill-payment`,
            requestHash,
            actorUserId: actor.id,
            createdAt: this.clock.now(),
          })
          .returning({ id: journalEntries.id });
        await tx.insert(journalLines).values([
          { entryId: entry!.id, lineNo: 1, accountId: payables.id, direction: 'debit', amountMinor: amount },
          { entryId: entry!.id, lineNo: 2, accountId: money.id, direction: 'credit', amountMinor: amount },
        ]);
        await tx.insert(billPayments).values({
          spaceId,
          billId: bill.id,
          paidOn,
          amountMinor: amount,
          moneyAccountId: money.id,
          note: input.note ?? null,
          entryId: entry!.id,
          actorUserId: actor.id,
          idempotencyKey,
          requestHash,
          createdAt: this.clock.now(),
        });
        await tx.update(supplierBills).set({ state: amount === owed ? 'paid' : 'part_paid' }).where(eq(supplierBills.id, bill.id));
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const [winner] = await this.db.select().from(billPayments).where(and(eq(billPayments.spaceId, spaceId), eq(billPayments.idempotencyKey, idempotencyKey)));
        if (winner?.requestHash === requestHash) return this.get(actor.id, spaceId, winner.billId);
      }
      throw dbRefusal(err) ?? err;
    }
    return this.get(actor.id, spaceId, bill.id);
  }

  async get(userId: string, spaceId: string, billId: string): Promise<BillView> {
    await this.business(userId, spaceId, 'ledger.read');
    return (await this.views([await this.bill(spaceId, billId)]))[0]!;
  }

  /** US-044: a month of purchases — what was billed (the expense) and what was paid (the cash). */
  async month(userId: string, spaceId: string, month?: string): Promise<PurchasesMonth> {
    const space = await this.business(userId, spaceId, 'ledger.read');
    const m = month ?? this.today(space.timezone).slice(0, 7);
    const [y, mo] = m.split('-').map(Number) as [number, number];
    const last = `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`;
    const rows = await this.db
      .select()
      .from(supplierBills)
      .where(and(eq(supplierBills.spaceId, spaceId), gte(supplierBills.billedOn, `${m}-01`), lte(supplierBills.billedOn, last)))
      .orderBy(desc(supplierBills.billedOn), desc(supplierBills.createdAt));
    const [paid] = await this.db
      .select({ total: sql<string>`coalesce(sum(${billPayments.amountMinor}), 0)::text` })
      .from(billPayments)
      .where(and(eq(billPayments.spaceId, spaceId), gte(billPayments.paidOn, `${m}-01`), lte(billPayments.paidOn, last)));
    return {
      month: m,
      billedMinor: rows.filter((r) => r.state !== 'cancelled').reduce((s, r) => s + r.totalMinor, 0n).toString(),
      paidMinor: paid?.total ?? '0',
      bills: await this.views(rows),
    };
  }

  /** Bills still owed on — what available money counts as committed (US-016). */
  async openBills(spaceId: string, dueBy?: string): Promise<BillView[]> {
    const rows = await this.db
      .select()
      .from(supplierBills)
      .where(and(eq(supplierBills.spaceId, spaceId), inArray(supplierBills.state, ['open', 'part_paid']), ...(dueBy ? [lte(supplierBills.dueOn, dueBy)] : [])))
      .orderBy(asc(supplierBills.dueOn));
    return this.views(rows);
  }

  // ---------------------------------------------------------------------------------------------

  private async business(userId: string, spaceId: string, action: 'ledger.post' | 'ledger.read') {
    const space = await this.spaces.requirePermission(userId, spaceId, action);
    if (space.kind !== 'business') throw new AppError(HttpStatus.CONFLICT, 'business_only', 'Purchases and suppliers belong to a business.');
    return space;
  }

  private async supplier(spaceId: string, id: string): Promise<Supplier> {
    const [row] = await this.db.select().from(suppliers).where(and(eq(suppliers.id, id), eq(suppliers.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'supplier_not_found', 'No supplier with this id in the space.');
    return row;
  }

  private async bill(spaceId: string, id: string): Promise<SupplierBill> {
    const [row] = await this.db.select().from(supplierBills).where(and(eq(supplierBills.id, id), eq(supplierBills.spaceId, spaceId)));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'bill_not_found', 'No bill with this id in the space.');
    return row;
  }

  /** What is still owed on each bill: its total less what was paid. */
  async outstanding(rows: SupplierBill[], db: Pick<Database, 'select'> = this.db): Promise<Map<string, bigint>> {
    const open = rows.filter((r) => r.state === 'open' || r.state === 'part_paid');
    const paid =
      open.length === 0
        ? []
        : await db
            .select({ billId: billPayments.billId, total: sql<string>`sum(${billPayments.amountMinor})::text` })
            .from(billPayments)
            .where(
              inArray(
                billPayments.billId,
                open.map((r) => r.id),
              ),
            )
            .groupBy(billPayments.billId);
    const settled = new Map(paid.map((p) => [p.billId, BigInt(p.total)]));
    return new Map(rows.map((r) => [r.id, open.includes(r) ? r.totalMinor - (settled.get(r.id) ?? 0n) : 0n]));
  }

  private async supplierViews(rows: Supplier[]): Promise<SupplierView[]> {
    if (rows.length === 0) return [];
    const bills = await this.db
      .select()
      .from(supplierBills)
      .where(
        inArray(
          supplierBills.supplierId,
          rows.map((r) => r.id),
        ),
      );
    const owed = await this.outstanding(bills);
    return rows.map((s) => {
      const theirs = bills.filter((b) => b.supplierId === s.id);
      return {
        id: s.id,
        name: s.name,
        taxId: s.taxId,
        taxIdCheckDigitOk: s.taxId ? taxIdCheckDigitOk(s.taxId) : null,
        email: s.email,
        phone: s.phone,
        address: s.address,
        paymentTermsDays: s.paymentTermsDays,
        note: s.note,
        archived: s.archivedAt !== null,
        owedMinor: theirs.reduce((sum, b) => sum + (owed.get(b.id) ?? 0n), 0n).toString(),
        billCount: theirs.length,
      };
    });
  }

  private async views(rows: SupplierBill[]): Promise<BillView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [lines, payments, people, owed] = await Promise.all([
      this.db.select().from(supplierBillLines).where(inArray(supplierBillLines.billId, ids)).orderBy(asc(supplierBillLines.lineNo)),
      this.db.select().from(billPayments).where(inArray(billPayments.billId, ids)).orderBy(asc(billPayments.paidOn), asc(billPayments.createdAt)),
      this.db
        .select({ id: suppliers.id, name: suppliers.name })
        .from(suppliers)
        .where(inArray(suppliers.id, [...new Set(rows.map((r) => r.supplierId))])),
      this.outstanding(rows),
    ]);
    return rows.map((r) => ({
      id: r.id,
      supplierId: r.supplierId,
      supplierName: people.find((p) => p.id === r.supplierId)?.name ?? '',
      reference: r.reference,
      ncf: ncfOf(r.reference),
      billedOn: r.billedOn,
      dueOn: r.dueOn,
      totalMinor: r.totalMinor.toString(),
      itbisMinor: r.itbisMinor.toString(),
      itbisRuleSetId: r.itbisRuleSetId,
      outstandingMinor: (owed.get(r.id) ?? 0n).toString(),
      state: r.state,
      note: r.note,
      lines: lines
        .filter((l) => l.billId === r.id)
        .map((l) => ({
          lineNo: l.lineNo,
          description: l.description,
          amountMinor: l.amountMinor.toString(),
          expenseAccountId: l.expenseAccountId,
          itemId: l.itemId,
          quantity: l.quantityMilli === null ? null : formatQuantity(l.quantityMilli),
          itbisTreatment: l.itbisTreatment,
          itbisBp: l.itbisBp,
          itbisMinor: l.itbisMinor.toString(),
        })),
      payments: payments
        .filter((p) => p.billId === r.id)
        .map((p) => ({ id: p.id, paidOn: p.paidOn, amountMinor: p.amountMinor.toString(), moneyAccountId: p.moneyAccountId, note: p.note })),
      createdAt: r.createdAt.toISOString(),
    }));
  }

  private today(timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(this.clock.now());
  }
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
