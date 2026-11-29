import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { addDays, nonWorkingDay, periodEnd, type RuleStanding, statutoryDue, type TaxCategory } from '@ufe/shared';
import { and, eq, gte, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import { HolidaysService } from '../calendar/holidays.service';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, attachments, journalEntries, journalLines, reconciliations, saleLines, sales, supplierBillLines, supplierBills } from '../db/schema';
import { RulesService, type RuleSetView } from '../rules/rules.service';
import { SpacesService } from '../spaces/spaces.service';
import { TaxProfileService } from './tax-profile.service';

type Rate = 'general' | 'reduced';

/** US-090 / FR-183: one document behind a base line, with the entry it posted. */
export interface BaseItem {
  kind: 'sale' | 'bill';
  id: string;
  reference: string | null;
  date: string;
  entryId: string;
  netMinor: string;
  itbisMinor: string;
}

export interface BaseLine {
  rate: Rate;
  rateBp: number;
  netMinor: string;
  itbisMinor: string;
  documents: number;
  /** FR-183, AC-17.1: every document that makes up the line, each linked to its entry. */
  items: BaseItem[];
}

/**
 * FR-187: what moved since the previous month, in the same components, and why — more or less activity,
 * a rule change, or both. Null when the previous month has nothing to compare with.
 */
export interface EstimateChange {
  previousPeriod: string;
  base: { chargedNetDeltaMinor: string; paidNetDeltaMinor: string };
  rate: { changed: boolean; previous: { version: number; generalBp: number; reducedBp: number } };
  result: { previousDifferenceMinor: string; deltaMinor: string };
  cause: 'activity' | 'rule' | 'activity_and_rule' | 'none';
}

export type ConfidenceReason =
  | { code: 'unreconciled'; accounts: { id: string; name: string | null; templateKey: string | null }[] }
  | { code: 'bills_without_document'; count: number }
  | { code: 'imported_entries'; count: number };

export interface RuleRef {
  id: string;
  version: number;
  title: string;
  standing: RuleStanding;
  signed: boolean;
}

/**
 * E17 / US-089 / FR-182: an IT-1 estimate a taxpayer can take apart. Six components, each visible on its
 * own: the base, the rate, the result, the confidence, the next action, and the basis it was drawn from.
 * It is always an estimate — never a payable, an invoice or a filed figure (FR-186) — and when the records
 * behind it are incomplete it says so rather than show a smaller number (FR-185).
 */
export interface ItbisEstimate {
  kind: 'estimate';
  obligation: 'it1';
  period: string;
  /** 1. What the tax is worked out on: ITBIS charged on sales and paid on bills, by rate. */
  base: { charged: BaseLine[]; paid: BaseLine[]; sales: number; bills: number };
  /** 2. The rates, from the ITBIS rule set in force at the period's end. */
  rate: { generalBp: number; reducedBp: number; ruleSet: RuleRef };
  /** 3. Charged minus paid: to declare when positive, in your favour when negative. */
  result: { chargedMinor: string; paidMinor: string; differenceMinor: string; direction: 'to_declare' | 'in_favour' | 'nil'; complete: boolean };
  /** 4. FR-184: how complete the records behind it are, and why not. */
  confidence: { level: 'high' | 'medium' | 'low'; reasons: ConfidenceReason[] };
  /** 5. What to do next: fix what lowers confidence first; otherwise file by the due date. */
  nextAction: { code: 'reconcile' | 'attach_documents' | 'review_imports' | 'file'; dueOn: string | null };
  /** 6. What it was drawn from: the profile in force and the rule sets, by version. */
  basis: { profile: { id: string; category: TaxCategory; taxId: string; effectiveFrom: string }; itbis: RuleRef; deadlines: RuleRef | null };
  /** FR-187: the change since the previous month, attributed. */
  change: EstimateChange | null;
}

@Injectable()
export class TaxEstimateService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly spaces: SpacesService,
    private readonly rules: RulesService,
    private readonly holidays: HolidaysService,
    private readonly taxProfiles: TaxProfileService,
  ) {}

  async itbis(userId: string, spaceId: string, period: string): Promise<ItbisEstimate> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    if (space.kind !== 'business') throw new AppError(HttpStatus.BAD_REQUEST, 'business_only', 'A tax estimate is for a business.');
    const from = `${period}-01`;
    const to = periodEnd(period);
    // US-086: only from a confirmed profile in force, registered for ITBIS.
    const profile = await this.taxProfiles.forCalculation(spaceId, to);
    if (!profile.itbisRegistered) {
      throw new AppError(HttpStatus.CONFLICT, 'itbis_not_registered', 'Your tax profile says the business is not registered for ITBIS, so it has no IT-1.', { effectiveFrom: profile.effectiveFrom });
    }
    // AC-17.5: a set past its review is refused, by name.
    const set = await this.rules.forCalculation('itbis', to);

    const { charged: chargedLines, paid: paidLines } = await this.base(spaceId, from, to);
    const sum = (rows: BaseLine[]) => rows.reduce((s, l) => s + BigInt(l.itbisMinor), 0n);
    const [saleCount] = await this.db
      .select({ n: sql<number>`count(distinct ${sales.id})::int` })
      .from(sales)
      .innerJoin(saleLines, eq(saleLines.saleId, sales.id))
      .where(and(eq(sales.spaceId, spaceId), gte(sales.soldOn, from), lte(sales.soldOn, to), ne(sales.state, 'cancelled'), inArray(saleLines.itbisTreatment, ['general', 'reduced'])));
    const taxedBills = await this.db
      .select({ id: supplierBills.id, entryId: supplierBills.entryId })
      .from(supplierBills)
      .where(and(eq(supplierBills.spaceId, spaceId), gte(supplierBills.billedOn, from), lte(supplierBills.billedOn, to), ne(supplierBills.state, 'cancelled'), sql`${supplierBills.itbisMinor} > 0`));

    // FR-184: what lowers confidence, each named.
    const reasons: ConfidenceReason[] = [];
    const banks = await this.db
      .select({ id: accounts.id, name: accounts.name, templateKey: accounts.templateKey })
      .from(accounts)
      .where(and(eq(accounts.spaceId, spaceId), eq(accounts.moneyKind, 'bank'), eq(accounts.isGroup, false), sql`${accounts.archivedAt} is null`));
    const used = banks.length
      ? new Set(
          (
            await this.db
              .selectDistinct({ id: journalLines.accountId })
              .from(journalLines)
              .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
              .where(and(inArray(journalLines.accountId, banks.map((b) => b.id)), lte(journalEntries.entryDate, to)))
          ).map((r) => r.id),
        )
      : new Set<string>();
    const reconciled = used.size
      ? new Set(
          (
            await this.db
              .selectDistinct({ id: reconciliations.accountId })
              .from(reconciliations)
              .where(and(inArray(reconciliations.accountId, [...used]), gte(reconciliations.periodEnd, to), inArray(reconciliations.state, ['balanced', 'carried'])))
          ).map((r) => r.id),
        )
      : new Set<string>();
    const unreconciled = banks.filter((b) => used.has(b.id) && !reconciled.has(b.id));
    if (unreconciled.length) reasons.push({ code: 'unreconciled', accounts: unreconciled });
    if (taxedBills.length) {
      const proven = new Set(
        (await this.db.selectDistinct({ id: attachments.entryId }).from(attachments).where(and(isNotNull(attachments.entryId), inArray(attachments.entryId, taxedBills.map((b) => b.entryId))))).map((r) => r.id),
      );
      const missing = taxedBills.filter((b) => !proven.has(b.entryId)).length;
      if (missing) reasons.push({ code: 'bills_without_document', count: missing });
    }
    const [imported] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(journalEntries)
      .where(and(eq(journalEntries.spaceId, spaceId), eq(journalEntries.source, 'import'), gte(journalEntries.entryDate, from), lte(journalEntries.entryDate, to)));
    if (imported!.n > 0) reasons.push({ code: 'imported_entries', count: imported!.n });

    const difference = sum(chargedLines) - sum(paidLines);
    const deadlines = (await this.rules.schedule('tax_deadlines')).find((s) => s.effectiveFrom <= to && (s.effectiveTo === null || to <= s.effectiveTo)) ?? null;
    let dueOn: string | null = null;
    if (deadlines) {
      const statutory = statutoryDue('it1', period, deadlines.values);
      if (statutory) {
        const days = await this.holidays.between(statutory, addDays(statutory, 10));
        dueOn = deadlines.values.nonWorkingDay === 'next_working_day' ? (nonWorkingDay(statutory, days)?.nextWorkingDay ?? statutory) : statutory;
      }
    }
    const first = reasons[0]?.code;
    return {
      kind: 'estimate',
      obligation: 'it1',
      period,
      base: { charged: chargedLines, paid: paidLines, sales: saleCount!.n, bills: taxedBills.length },
      rate: { generalBp: Number(set.values.generalRateBp), reducedBp: Number(set.values.reducedRateBp), ruleSet: ref(set) },
      result: {
        chargedMinor: sum(chargedLines).toString(),
        paidMinor: sum(paidLines).toString(),
        differenceMinor: difference.toString(),
        direction: difference > 0n ? 'to_declare' : difference < 0n ? 'in_favour' : 'nil',
        complete: reasons.length === 0,
      },
      confidence: { level: reasons.length === 0 ? 'high' : reasons.length === 1 ? 'medium' : 'low', reasons },
      nextAction: {
        code: first === 'unreconciled' ? 'reconcile' : first === 'bills_without_document' ? 'attach_documents' : first === 'imported_entries' ? 'review_imports' : 'file',
        dueOn,
      },
      basis: { profile: { id: profile.id, category: profile.category, taxId: profile.taxId, effectiveFrom: profile.effectiveFrom }, itbis: ref(set), deadlines: deadlines ? ref(deadlines) : null },
      change: await this.change(spaceId, period, set, chargedLines, paidLines, difference),
    };
  }

  /** FR-183: the documents behind the base, one per sale or bill and rate, grouped into lines by rate. */
  private async base(spaceId: string, from: string, to: string): Promise<{ charged: BaseLine[]; paid: BaseLine[] }> {
    const saleRows = await this.db
      .select({
        id: sales.id,
        reference: sales.reference,
        date: sales.soldOn,
        entryId: sales.entryId,
        treatment: saleLines.itbisTreatment,
        bp: saleLines.itbisBp,
        net: sql<string>`sum(${saleLines.amountMinor})::text`,
        tax: sql<string>`sum(${saleLines.itbisMinor})::text`,
      })
      .from(saleLines)
      .innerJoin(sales, eq(sales.id, saleLines.saleId))
      .where(and(eq(sales.spaceId, spaceId), gte(sales.soldOn, from), lte(sales.soldOn, to), ne(sales.state, 'cancelled'), inArray(saleLines.itbisTreatment, ['general', 'reduced'])))
      .groupBy(sales.id, sales.reference, sales.soldOn, sales.entryId, saleLines.itbisTreatment, saleLines.itbisBp);
    const billRows = await this.db
      .select({
        id: supplierBills.id,
        reference: supplierBills.reference,
        date: supplierBills.billedOn,
        entryId: supplierBills.entryId,
        treatment: supplierBillLines.itbisTreatment,
        bp: supplierBillLines.itbisBp,
        net: sql<string>`sum(${supplierBillLines.amountMinor})::text`,
        tax: sql<string>`sum(${supplierBillLines.itbisMinor})::text`,
      })
      .from(supplierBillLines)
      .innerJoin(supplierBills, eq(supplierBills.id, supplierBillLines.billId))
      .where(and(eq(supplierBills.spaceId, spaceId), gte(supplierBills.billedOn, from), lte(supplierBills.billedOn, to), ne(supplierBills.state, 'cancelled'), inArray(supplierBillLines.itbisTreatment, ['general', 'reduced'])))
      .groupBy(supplierBills.id, supplierBills.reference, supplierBills.billedOn, supplierBills.entryId, supplierBillLines.itbisTreatment, supplierBillLines.itbisBp);
    const group = (kind: BaseItem['kind'], rows: typeof billRows): BaseLine[] => {
      const lines = new Map<string, BaseLine>();
      for (const r of rows) {
        const key = `${r.treatment}:${r.bp}`;
        const line = lines.get(key) ?? { rate: r.treatment as Rate, rateBp: r.bp!, netMinor: '0', itbisMinor: '0', documents: 0, items: [] };
        line.netMinor = (BigInt(line.netMinor) + BigInt(r.net)).toString();
        line.itbisMinor = (BigInt(line.itbisMinor) + BigInt(r.tax)).toString();
        line.items.push({ kind, id: r.id, reference: r.reference, date: r.date, entryId: r.entryId, netMinor: r.net, itbisMinor: r.tax });
        line.documents = line.items.length;
        lines.set(key, line);
      }
      for (const l of lines.values()) l.items.sort((a, b) => a.date.localeCompare(b.date) || (a.reference ?? '').localeCompare(b.reference ?? ''));
      return [...lines.values()].sort((a, b) => b.rateBp - a.rateBp);
    };
    return { charged: group('sale', saleRows), paid: group('bill', billRows) };
  }

  /**
   * FR-187: the previous month in the same components. A movement in the base is activity; a different
   * rule set or rates is a rule change. It is a comparison of records, not a second estimate.
   */
  private async change(spaceId: string, period: string, set: RuleSetView, charged: BaseLine[], paid: BaseLine[], difference: bigint): Promise<EstimateChange | null> {
    const [y, m] = period.split('-').map(Number) as [number, number];
    const prev = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
    const prevTo = periodEnd(prev);
    const prevSet = (await this.rules.schedule('itbis')).find((x) => x.effectiveFrom <= prevTo && (x.effectiveTo === null || prevTo <= x.effectiveTo));
    if (!prevSet) return null;
    const before = await this.base(spaceId, `${prev}-01`, prevTo);
    const net = (lines: BaseLine[]) => lines.reduce((s, l) => s + BigInt(l.netMinor), 0n);
    const tax = (lines: BaseLine[]) => lines.reduce((s, l) => s + BigInt(l.itbisMinor), 0n);
    const prevDifference = tax(before.charged) - tax(before.paid);
    const chargedDelta = net(charged) - net(before.charged);
    const paidDelta = net(paid) - net(before.paid);
    const bp = (x: RuleSetView, k: string) => Number(x.values[k]);
    const ruleChanged = prevSet.id !== set.id && (bp(prevSet, 'generalRateBp') !== bp(set, 'generalRateBp') || bp(prevSet, 'reducedRateBp') !== bp(set, 'reducedRateBp'));
    const activity = chargedDelta !== 0n || paidDelta !== 0n;
    return {
      previousPeriod: prev,
      base: { chargedNetDeltaMinor: chargedDelta.toString(), paidNetDeltaMinor: paidDelta.toString() },
      rate: { changed: ruleChanged, previous: { version: prevSet.version, generalBp: bp(prevSet, 'generalRateBp'), reducedBp: bp(prevSet, 'reducedRateBp') } },
      result: { previousDifferenceMinor: prevDifference.toString(), deltaMinor: (difference - prevDifference).toString() },
      cause: activity && ruleChanged ? 'activity_and_rule' : ruleChanged ? 'rule' : activity ? 'activity' : 'none',
    };
  }
}

function ref(s: RuleSetView): RuleRef {
  return { id: s.id, version: s.version, title: s.title, standing: s.standing, signed: s.reviewer !== null };
}
