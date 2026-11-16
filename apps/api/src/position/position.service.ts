import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { PolicyKind } from '@ufe/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { debts, goals, obligations, retirementBalances } from '../db/schema';
import { NetWorthService, NetWorthView } from '../assets/net-worth.service';
import { committedOutflows, Commitments } from '../goals/commitments';
import { InsuranceService } from '../insurance/insurance.service';
import { SpacesService } from '../spaces/spaces.service';

/** A section is shown with what it rests on, shown with a gap named, or shown as missing — never left out (FR-304). */
type Status = 'shown' | 'partial' | 'missing';

export interface LiquiditySection {
  status: Status;
  missing: 'nothing_recorded' | null;
  accounts: { id: string; code: string; name: string | null; templateKey: string | null; moneyKind: string; balanceMinor: string }[];
  totalMinor: string;
  /** Owed on credit cards today — money already spent, kept beside the money that is there. */
  cardsOwedMinor: string;
  then: { asOf: string; totalMinor: string };
}

export interface NetWorthSection {
  status: Status;
  missing: 'nothing_recorded' | null;
  assetsMinor: string;
  liabilitiesMinor: string;
  netMinor: string;
  /** Where the assets come from: money, other ledger assets, the register. */
  parts: { moneyMinor: string; otherAccountsMinor: string; registerMinor: string };
  /** AC-30.4: every owned asset with no value — listed, never counted as zero. */
  unvalued: { id: string; description: string }[];
  then: { asOf: string; netMinor: string; unvaluedCount: number };
}

export interface ProtectionSection {
  status: Status;
  missing: 'none_recorded' | null;
  /** Policies in force today, by what they cover. */
  inForce: { id: string; insurer: string; kind: PolicyKind; insured: string; currency: string; sumInsuredMinor: string | null; endsOn: string | null; renewingSoon: boolean }[];
  /** Cover that has run out and was not ended on purpose. */
  lapsed: { id: string; insurer: string; kind: PolicyKind; insured: string; endedTermOn: string | null }[];
  /** Kinds with something in force, so what is not covered can be read off plainly. */
  kindsCovered: PolicyKind[];
}

export interface ResilienceSection {
  status: Status;
  missing: 'no_money_recorded' | 'no_commitments' | null;
  /** FR-305: liquid reserves ÷ committed monthly outflows, each part named. */
  reservesMinor: string;
  monthlyCommittedMinor: string;
  /** Whole and tenths, rounded down: "3.4" months. */
  months: string | null;
  commitments: Commitments['lines'];
  emergencyFund: { name: string; monthsAimed: number; targetMinor: string; savedMinor: string | null } | null;
  then: { asOf: string; reservesMinor: string; monthlyCommittedMinor: string; months: string | null };
}

export interface LongTermSection {
  status: Status;
  missing: 'none_recorded' | null;
  /** The latest balance of each retirement fund, as recorded — currencies kept apart. */
  retirement: { fund: string; asOf: string; currency: string; balanceMinor: string; source: string }[];
  retirementTotals: { currency: string; balanceMinor: string }[];
  /** Goals still open, with what is saved where an account holds it. */
  goals: { id: string; name: string; targetMinor: string; targetDate: string; savedMinor: string | null }[];
  /** Retirement is kept in a personal space; elsewhere it is not part of this space. */
  retirementKeptHere: boolean;
}

export interface PositionView {
  asOf: string;
  since: string;
  currency: string;
  liquidity: LiquiditySection;
  netWorth: NetWorthSection;
  protection: ProtectionSection;
  resilience: ResilienceSection;
  longTerm: LongTermSection;
}

const isLiquid = (kind: string | null) => kind !== null && kind !== 'credit_card';

/** Months covered in tenths, rounded down; none when nothing is committed. */
export function monthsCovered(reserves: bigint, monthly: bigint): string | null {
  if (monthly <= 0n) return null;
  const tenths = (reserves > 0n ? reserves : 0n) * 10n / monthly;
  return `${tenths / 10n}.${tenths % 10n}`;
}

/**
 * E30 / US-129 / FR-302–FR-305: the whole position of a space in five sections — liquidity, net worth,
 * protection, resilience, long-term — each broken into what it is made of, set against the person's own
 * position on an earlier date. It is read from records already kept: nothing is stored, nothing is
 * graded, and no other person's figures are ever involved (FR-303). A section with nothing behind it is
 * returned as missing, so the page can say so (FR-304).
 */
@Injectable()
export class PositionService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly netWorth: NetWorthService,
    private readonly insurance: InsuranceService,
  ) {}

  async view(userId: string, spaceId: string, since?: string): Promise<PositionView> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const earlier = since ?? threeMonthsBefore(today);
    if (earlier >= today) throw new AppError(HttpStatus.BAD_REQUEST, 'since_not_before_today', 'Compare with a day before today.');

    const now = await this.netWorth.compute(userId, spaceId);
    const then = await this.netWorth.compute(userId, spaceId, earlier);

    const liquidity = this.liquidity(now, then);
    const commitmentsNow = await this.commitments(spaceId, today);
    const commitmentsThen = await this.commitments(spaceId, earlier);
    const resilience = await this.resilience(spaceId, liquidity, commitmentsNow, commitmentsThen, earlier);

    return {
      asOf: today,
      since: earlier,
      currency: space.functionalCurrency,
      liquidity,
      netWorth: this.netWorthSection(now, then),
      protection: await this.protection(userId, spaceId),
      resilience,
      longTerm: await this.longTerm(spaceId, space.kind === 'personal'),
    };
  }

  private liquidity(now: NetWorthView, then: NetWorthView): LiquiditySection {
    const money = now.accounts.assets.filter((a) => isLiquid(a.moneyKind));
    const total = money.reduce((s, a) => s + BigInt(a.balanceMinor), 0n);
    const thenTotal = then.accounts.assets.filter((a) => isLiquid(a.moneyKind)).reduce((s, a) => s + BigInt(a.balanceMinor), 0n);
    const cards = now.accounts.liabilities.filter((a) => a.moneyKind === 'credit_card').reduce((s, a) => s + BigInt(a.balanceMinor), 0n);
    return {
      status: money.length ? 'shown' : 'missing',
      missing: money.length ? null : 'nothing_recorded',
      accounts: money.map((a) => ({ id: a.id, code: a.code, name: a.name, templateKey: a.templateKey, moneyKind: a.moneyKind!, balanceMinor: a.balanceMinor })),
      totalMinor: total.toString(),
      cardsOwedMinor: cards.toString(),
      then: { asOf: then.asOf, totalMinor: thenTotal.toString() },
    };
  }

  private netWorthSection(now: NetWorthView, then: NetWorthView): NetWorthSection {
    const money = now.accounts.assets.filter((a) => isLiquid(a.moneyKind)).reduce((s, a) => s + BigInt(a.balanceMinor), 0n);
    const allAccounts = now.accounts.assets.reduce((s, a) => s + BigInt(a.balanceMinor), 0n);
    const unvalued = now.register.assets.filter((a) => a.amountMinor === null).map((a) => ({ id: a.id, description: a.description }));
    const nothing = now.accounts.assets.length === 0 && now.accounts.liabilities.length === 0 && now.register.assets.length === 0;
    return {
      status: nothing ? 'missing' : unvalued.length ? 'partial' : 'shown',
      missing: nothing ? 'nothing_recorded' : null,
      assetsMinor: now.assetsMinor,
      liabilitiesMinor: now.liabilitiesMinor,
      netMinor: now.netWorthMinor,
      parts: { moneyMinor: money.toString(), otherAccountsMinor: (allAccounts - money).toString(), registerMinor: now.register.totalMinor },
      unvalued,
      then: { asOf: then.asOf, netMinor: then.netWorthMinor, unvaluedCount: then.register.assets.filter((a) => a.amountMinor === null).length },
    };
  }

  private async protection(userId: string, spaceId: string): Promise<ProtectionSection> {
    const policies = await this.insurance.list(userId, spaceId);
    const inForce = policies
      .filter((p) => p.state === 'active' || p.state === 'renewing_soon')
      .map((p) => ({
        id: p.id,
        insurer: p.insurer,
        kind: p.kind,
        insured: p.insured,
        currency: p.currency,
        sumInsuredMinor: p.sumInsuredMinor,
        endsOn: p.currentTerm?.endsOn ?? null,
        renewingSoon: p.state === 'renewing_soon',
      }));
    const lapsed = policies.filter((p) => p.state === 'lapsed').map((p) => ({ id: p.id, insurer: p.insurer, kind: p.kind, insured: p.insured, endedTermOn: p.terms.at(-1)?.endsOn ?? null }));
    const status: Status = policies.length === 0 || (inForce.length === 0 && lapsed.length === 0) ? 'missing' : lapsed.length ? 'partial' : 'shown';
    return { status, missing: status === 'missing' ? 'none_recorded' : null, inForce, lapsed, kindsCovered: [...new Set(inForce.map((p) => p.kind))] };
  }

  private async resilience(spaceId: string, liquidity: LiquiditySection, now: Commitments, then: Commitments, earlier: string): Promise<ResilienceSection> {
    const reserves = BigInt(liquidity.totalMinor);
    const monthly = BigInt(now.monthlyMinor);
    const missing = liquidity.status === 'missing' ? 'no_money_recorded' : monthly === 0n ? 'no_commitments' : null;
    const [fund] = await this.db
      .select()
      .from(goals)
      .where(and(eq(goals.spaceId, spaceId), eq(goals.kind, 'emergency_fund'), inArray(goals.status, ['active', 'paused', 'achieved'])))
      .limit(1);
    let emergencyFund: ResilienceSection['emergencyFund'] = null;
    if (fund) {
      const saved = fund.linkedAccountId ? ((await this.balances([fund.linkedAccountId])).get(fund.linkedAccountId) ?? 0n) : null;
      emergencyFund = { name: fund.name, monthsAimed: fund.months!, targetMinor: (BigInt(fund.months!) * monthly).toString(), savedMinor: saved === null ? null : saved.toString() };
    }
    return {
      status: missing ? 'missing' : 'shown',
      missing,
      reservesMinor: reserves.toString(),
      monthlyCommittedMinor: now.monthlyMinor,
      months: missing ? null : monthsCovered(reserves, monthly),
      commitments: now.lines,
      emergencyFund,
      then: { asOf: earlier, reservesMinor: liquidity.then.totalMinor, monthlyCommittedMinor: then.monthlyMinor, months: monthsCovered(BigInt(liquidity.then.totalMinor), BigInt(then.monthlyMinor)) },
    };
  }

  private async longTerm(spaceId: string, personal: boolean): Promise<LongTermSection> {
    const latest = new Map<string, typeof retirementBalances.$inferSelect>();
    if (personal) {
      const rows = await this.db.select().from(retirementBalances).where(eq(retirementBalances.spaceId, spaceId)).orderBy(desc(retirementBalances.asOf), desc(retirementBalances.createdAt));
      for (const r of rows) if (!latest.has(r.fund)) latest.set(r.fund, r);
    }
    const retirement = [...latest.values()].map((r) => ({ fund: r.fund, asOf: r.asOf, currency: r.currency, balanceMinor: r.balanceMinor.toString(), source: r.source }));
    const totals = new Map<string, bigint>();
    for (const r of retirement) totals.set(r.currency, (totals.get(r.currency) ?? 0n) + BigInt(r.balanceMinor));
    const open = await this.db
      .select()
      .from(goals)
      .where(and(eq(goals.spaceId, spaceId), eq(goals.kind, 'custom'), inArray(goals.status, ['active', 'paused'])))
      .orderBy(goals.targetDate);
    const saved = await this.balances(open.flatMap((g) => (g.linkedAccountId ? [g.linkedAccountId] : [])));
    const goalLines = open.map((g) => ({ id: g.id, name: g.name, targetMinor: g.targetMinor.toString(), targetDate: g.targetDate, savedMinor: g.linkedAccountId ? (saved.get(g.linkedAccountId) ?? 0n).toString() : null }));
    const nothing = retirement.length === 0 && goalLines.length === 0;
    return {
      status: nothing ? 'missing' : 'shown',
      missing: nothing ? 'none_recorded' : null,
      retirement,
      retirementTotals: [...totals].map(([currency, v]) => ({ currency, balanceMinor: v.toString() })),
      goals: goalLines,
      retirementKeptHere: personal,
    };
  }

  /** FR-062's committed outflows as they stood on a date — a debt's plan counts while the debt was still owed then. */
  private async commitments(spaceId: string, date: string): Promise<Commitments> {
    const rows = await this.db
      .select({
        id: obligations.id,
        payee: obligations.payee,
        kind: obligations.kind,
        cadence: obligations.cadence,
        amountMinor: obligations.amountMinor,
        startsOn: obligations.startsOn,
        endsOn: obligations.endsOn,
        liabilityAccountId: debts.liabilityAccountId,
      })
      .from(obligations)
      .leftJoin(debts, eq(debts.id, obligations.debtId))
      .where(eq(obligations.spaceId, spaceId));
    const owed = await this.balances(
      rows.flatMap((r) => (r.liabilityAccountId ? [r.liabilityAccountId] : [])),
      date,
    );
    return committedOutflows(
      rows.map((r) => ({ ...r, debtSettled: r.liabilityAccountId !== null && -(owed.get(r.liabilityAccountId) ?? 0n) <= 0n })),
      date,
    );
  }

  /** Debit-positive balances of accounts, on a date when one is given. */
  private async balances(accountIds: string[], date?: string): Promise<Map<string, bigint>> {
    if (accountIds.length === 0) return new Map();
    const rows = (
      await this.db.execute(sql`
        select l.account_id as id, sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end)::text as v
          from journal_lines l join journal_entries e on e.id = l.entry_id
         where l.account_id in (${sql.join(accountIds.map((id) => sql`${id}::uuid`), sql`, `)})
           ${date ? sql`and e.entry_date <= ${date}::date` : sql``}
         group by l.account_id
      `)
    ).rows as { id: string; v: string }[];
    return new Map(rows.map((r) => [r.id, BigInt(r.v)]));
  }
}

/** The same day three months before, or the month's last day when that month is shorter. */
export function threeMonthsBefore(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 - 3, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
