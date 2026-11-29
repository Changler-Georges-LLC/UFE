import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  CONSUMER_607_THRESHOLD_MINOR,
  dgiiFile,
  type DgiiFormat,
  type IncomeTypeCode,
  type Line606,
  line606,
  type Line607,
  line607,
  parseNcf,
  type PaymentFormCode,
  periodEnd,
  type PurchaseTypeCode,
} from '@ufe/shared';
import { and, eq, gte, inArray, lte, ne } from 'drizzle-orm';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, billPayments, customers, saleLines, sales, supplierBillLines, supplierBills, suppliers } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { TaxProfileService } from '../tax-profile/tax-profile.service';

/** Why a document is not in the file, so the taxpayer can fix it or knows it belongs elsewhere. */
export type ExclusionReason = 'no_ncf' | 'no_tax_id' | 'consumer_below_threshold' | 'consumer_without_tax_id' | 'ncf_not_for_607';

export interface FormatRow {
  documentId: string;
  reference: string;
  date: string;
  /** The line as it goes in the file. */
  line: string;
  /** What UFE suggested rather than knew — the purchase type and the goods/services split — to check. */
  suggested: string[];
}

/**
 * The 606 or 607 for a month, as a draft file: what goes in, line by line; what was left out and why;
 * and the text itself. It is the taxpayer's to check with the DGII's tool and send — UFE sends nothing.
 */
export interface DgiiFormatView {
  format: DgiiFormat;
  period: string;
  taxId: string;
  rows: FormatRow[];
  excluded: { documentId: string; reference: string | null; date: string; reason: ExclusionReason }[];
  text: string;
}

const GOODS_KEYS = new Set(['inventory', 'cost_of_sales']);

@Injectable()
export class DgiiFormatsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly spaces: SpacesService,
    private readonly taxProfiles: TaxProfileService,
  ) {}

  async build(userId: string, spaceId: string, format: DgiiFormat, period: string): Promise<DgiiFormatView> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    if (space.kind !== 'business') throw new AppError(HttpStatus.BAD_REQUEST, 'business_only', 'The DGII formats are for a business.');
    const to = periodEnd(period);
    // The sender's RNC is the one the taxpayer confirmed for the month (US-086).
    const profile = await this.taxProfiles.forCalculation(spaceId, to);
    const built = format === '606' ? await this.purchases(spaceId, `${period}-01`, to) : await this.sales(spaceId, `${period}-01`, to);
    return { format, period, taxId: profile.taxId, ...built, text: dgiiFile(format, profile.taxId, period, built.rows.map((r) => r.line)) };
  }

  private async purchases(spaceId: string, from: string, to: string): Promise<Pick<DgiiFormatView, 'rows' | 'excluded'>> {
    const bills = await this.db
      .select({ id: supplierBills.id, reference: supplierBills.reference, date: supplierBills.billedOn, itbis: supplierBills.itbisMinor, state: supplierBills.state, taxId: suppliers.taxId })
      .from(supplierBills)
      .innerJoin(suppliers, eq(suppliers.id, supplierBills.supplierId))
      .where(and(eq(supplierBills.spaceId, spaceId), gte(supplierBills.billedOn, from), lte(supplierBills.billedOn, to), ne(supplierBills.state, 'cancelled')))
      .orderBy(supplierBills.billedOn);
    const ids = bills.map((b) => b.id);
    const lines = ids.length
      ? await this.db
          .select({ billId: supplierBillLines.billId, amount: supplierBillLines.amountMinor, itemId: supplierBillLines.itemId, key: accounts.templateKey, type: accounts.type })
          .from(supplierBillLines)
          .innerJoin(accounts, eq(accounts.id, supplierBillLines.expenseAccountId))
          .where(inArray(supplierBillLines.billId, ids))
      : [];
    const payments = ids.length
      ? await this.db
          .select({ billId: billPayments.billId, paidOn: billPayments.paidOn, kind: accounts.moneyKind })
          .from(billPayments)
          .innerJoin(accounts, eq(accounts.id, billPayments.moneyAccountId))
          .where(inArray(billPayments.billId, ids))
      : [];
    const rows: FormatRow[] = [];
    const excluded: DgiiFormatView['excluded'] = [];
    for (const b of bills) {
      const parsed = b.reference ? parseNcf(b.reference) : null;
      if (!parsed || !('ncf' in parsed)) {
        excluded.push({ documentId: b.id, reference: b.reference, date: b.date, reason: 'no_ncf' });
        continue;
      }
      if (!b.taxId) {
        excluded.push({ documentId: b.id, reference: b.reference, date: b.date, reason: 'no_tax_id' });
        continue;
      }
      const mine = lines.filter((l) => l.billId === b.id);
      const isGoods = (l: (typeof mine)[number]) => l.itemId !== null || GOODS_KEYS.has(l.key ?? '') || l.type === 'asset';
      const goods = mine.filter(isGoods).reduce((s, l) => s + l.amount, 0n);
      const services = mine.filter((l) => !isGoods(l)).reduce((s, l) => s + l.amount, 0n);
      const type: PurchaseTypeCode = mine.every((l) => l.itemId !== null || GOODS_KEYS.has(l.key ?? ''))
        ? '09'
        : mine.every((l) => l.type === 'asset')
          ? '10'
          : '02';
      const paid = payments.filter((p) => p.billId === b.id);
      const paidOn = b.state === 'paid' && paid.length ? paid.map((p) => p.paidOn).sort().at(-1)! : null;
      const forms = new Set(paid.map((p) => (p.kind === 'cash' ? '01' : p.kind === 'credit_card' || p.kind === 'debit_card' ? '03' : '02')));
      const paymentForm: PaymentFormCode = b.state !== 'paid' ? '04' : forms.size === 1 ? ([...forms][0] as PaymentFormCode) : '07';
      const line: Line606 = { supplierTaxId: b.taxId, purchaseType: type, ncf: parsed.ncf.value, modifiedNcf: null, issuedOn: b.date, paidOn, servicesMinor: services, goodsMinor: goods, itbisMinor: b.itbis, paymentForm };
      rows.push({ documentId: b.id, reference: parsed.ncf.value, date: b.date, line: line606(line), suggested: ['purchase_type', 'goods_services'] });
    }
    return { rows, excluded };
  }

  private async sales(spaceId: string, from: string, to: string): Promise<Pick<DgiiFormatView, 'rows' | 'excluded'>> {
    const list = await this.db
      .select({ id: sales.id, reference: sales.reference, date: sales.soldOn, kind: sales.kind, total: sales.totalMinor, itbis: sales.itbisMinor, taxId: customers.taxId, moneyKind: accounts.moneyKind })
      .from(sales)
      .leftJoin(customers, eq(customers.id, sales.customerId))
      .leftJoin(accounts, eq(accounts.id, sales.moneyAccountId))
      .where(and(eq(sales.spaceId, spaceId), gte(sales.soldOn, from), lte(sales.soldOn, to), ne(sales.state, 'cancelled')))
      .orderBy(sales.soldOn);
    const ids = list.map((s) => s.id);
    const nets = ids.length ? await this.db.select({ saleId: saleLines.saleId, amount: saleLines.amountMinor }).from(saleLines).where(inArray(saleLines.saleId, ids)) : [];
    const rows: FormatRow[] = [];
    const excluded: DgiiFormatView['excluded'] = [];
    for (const s of list) {
      const parsed = parseNcf(s.reference);
      if (!parsed || !('ncf' in parsed)) {
        excluded.push({ documentId: s.id, reference: s.reference, date: s.date, reason: 'no_ncf' });
        continue;
      }
      const kind = parsed.ncf.kind;
      if (kind === 'consumer') {
        // Art. 4: below the threshold, consumer invoices go only in the summary sent through the OFV.
        if (s.total < CONSUMER_607_THRESHOLD_MINOR) {
          excluded.push({ documentId: s.id, reference: s.reference, date: s.date, reason: 'consumer_below_threshold' });
          continue;
        }
        if (!s.taxId) {
          excluded.push({ documentId: s.id, reference: s.reference, date: s.date, reason: 'consumer_without_tax_id' });
          continue;
        }
      } else if (!['fiscal_credit', 'single_income', 'special_regime', 'government', 'export'].includes(kind)) {
        excluded.push({ documentId: s.id, reference: s.reference, date: s.date, reason: 'ncf_not_for_607' });
        continue;
      } else if (!s.taxId) {
        excluded.push({ documentId: s.id, reference: s.reference, date: s.date, reason: 'no_tax_id' });
        continue;
      }
      const net = nets.filter((n) => n.saleId === s.id).reduce((a, n) => a + n.amount, 0n);
      const cash = s.kind === 'cash' && s.moneyKind === 'cash' ? s.total : 0n;
      const card = s.kind === 'cash' && (s.moneyKind === 'credit_card' || s.moneyKind === 'debit_card') ? s.total : 0n;
      const bank = s.kind === 'cash' && cash === 0n && card === 0n ? s.total : 0n;
      const credit = s.kind === 'credit' ? s.total : 0n;
      const incomeType: IncomeTypeCode = '01';
      const line: Line607 = { customerTaxId: s.taxId!, ncf: parsed.ncf.value, modifiedNcf: null, incomeType, issuedOn: s.date, netMinor: net, itbisMinor: s.itbis, cashMinor: cash, bankMinor: bank, cardMinor: card, creditMinor: credit };
      rows.push({ documentId: s.id, reference: parsed.ncf.value, date: s.date, line: line607(line), suggested: ['income_type'] });
    }
    return { rows, excluded };
  }
}
