import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, AccountType, AssetCategory, assets, assetValuations, journalEntries, journalLines, MoneyKind, ValuationBasis } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { AssetStanding, standingOf } from './assets.service';
import { RequestDb } from '../db/request-db';

export interface NetWorthAccount {
  id: string;
  code: string;
  templateKey: string | null;
  name: string | null;
  moneyKind: MoneyKind | null;
  balanceMinor: string;
}

export interface NetWorthAsset {
  id: string;
  description: string;
  category: AssetCategory;
  standing: AssetStanding;
  /** Its latest valuation on or before the date; null when there is none — and then it adds nothing. */
  amountMinor: string | null;
  valuedOn: string | null;
  basis: ValuationBasis | null;
}

export interface NetWorthView {
  /** FR-066: net worth is always of a stated date. */
  asOf: string;
  netWorthMinor: string;
  /** Account balances that are assets, plus valued and estimated register assets. */
  assetsMinor: string;
  liabilitiesMinor: string;
  accounts: { assets: NetWorthAccount[]; liabilities: NetWorthAccount[] };
  register: { assets: NetWorthAsset[]; totalMinor: string };
  /**
   * FR-066 / AC-06.3: how complete the figure is — how many register assets carry a value, of how
   * many are owned on the date. `partial` when any has none (FR-067), or when a business's
   * invoices are not tracked yet.
   */
  coverage: {
    withValue: number;
    total: number;
    valued: number;
    estimated: number;
    unvalued: number;
    level: 'complete' | 'partial';
    reasons: ('unvalued_assets' | 'supplier_bills_not_tracked')[];
  };
}

/**
 * US-032 / FR-066–FR-068: assets less liabilities at a date, saying how much of it rests on
 * evidence. Ledger accounts give their balances as of the date; register assets give their latest
 * valuation by then, and one with none is listed as unvalued, never summed as zero. A transfer
 * between one's own accounts moves balances only, so it cannot change the figure (FR-068).
 */
@Injectable()
export class NetWorthService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly requestDb: RequestDb,
  ) {}

  async compute(userId: string, spaceId: string, asOf?: string): Promise<NetWorthView> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    return this.requestDb.forSpace(space.kind, async () => {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
      const date = asOf ?? today;
      if (date > today) throw new AppError(HttpStatus.BAD_REQUEST, 'as_of_in_future', 'Net worth is of today or a day before.');

      const balances = await this.db
        .select({
          id: accounts.id,
          code: accounts.code,
          type: accounts.type,
          templateKey: accounts.templateKey,
          name: accounts.name,
          moneyKind: accounts.moneyKind,
          net: sql<string>`(coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'debit'), 0) - coalesce(sum(${journalLines.amountMinor}) filter (where ${journalLines.direction} = 'credit'), 0))::text`,
        })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
        .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
        .where(and(eq(accounts.spaceId, spaceId), inArray(accounts.type, ['asset', 'liability'] as AccountType[]), lte(journalEntries.entryDate, date)))
        .groupBy(accounts.id)
        .orderBy(accounts.code);
      const side = (type: AccountType) =>
        balances
          .filter((b) => b.type === type)
          .map((b) => ({ ...b, balance: type === 'asset' ? BigInt(b.net) : -BigInt(b.net) }))
          .filter((b) => b.balance !== 0n)
          .map(({ id, code, templateKey, name, moneyKind, balance }) => ({ id, code, templateKey, name, moneyKind, balanceMinor: balance.toString() }));
      const ledgerAssets = side('asset');
      const ledgerLiabilities = side('liability');

      const register = await this.registerAsOf(spaceId, date);
      const registerTotal = register.reduce((s, a) => s + (a.amountMinor === null ? 0n : BigInt(a.amountMinor)), 0n);
      const sum = (list: { balanceMinor: string }[]) => list.reduce((s, a) => s + BigInt(a.balanceMinor), 0n);
      const assetsTotal = sum(ledgerAssets) + registerTotal;
      const liabilitiesTotal = sum(ledgerLiabilities);

      const count = (standing: AssetStanding) => register.filter((a) => a.standing === standing).length;
      const reasons: NetWorthView['coverage']['reasons'] = [];
      if (count('unvalued') > 0) reasons.push('unvalued_assets');
      if (space.kind === 'business') reasons.push('supplier_bills_not_tracked');
      return {
        asOf: date,
        netWorthMinor: (assetsTotal - liabilitiesTotal).toString(),
        assetsMinor: assetsTotal.toString(),
        liabilitiesMinor: liabilitiesTotal.toString(),
        accounts: { assets: ledgerAssets, liabilities: ledgerLiabilities },
        register: { assets: register, totalMinor: registerTotal.toString() },
        coverage: {
          withValue: count('valued') + count('estimated'),
          total: register.length,
          valued: count('valued'),
          estimated: count('estimated'),
          unvalued: count('unvalued'),
          level: reasons.length > 0 ? 'partial' : 'complete',
          reasons,
        },
      };
    });
  }

  /** Register assets owned on the date, each with its latest valuation by then. */
  private async registerAsOf(spaceId: string, date: string): Promise<NetWorthAsset[]> {
    const owned = (await this.db.select().from(assets).where(and(eq(assets.spaceId, spaceId), lte(assets.acquiredOn, date)))).filter(
      (a) => a.disposedOn === null || a.disposedOn > date,
    );
    if (owned.length === 0) return [];
    const valuations = await this.db
      .select()
      .from(assetValuations)
      .where(
        and(
          inArray(
            assetValuations.assetId,
            owned.map((a) => a.id),
          ),
          lte(assetValuations.valuedOn, date),
        ),
      )
      .orderBy(desc(assetValuations.valuedOn), desc(assetValuations.seq));
    return owned
      .map((a) => {
        const latest = valuations.find((v) => v.assetId === a.id) ?? null;
        return {
          id: a.id,
          description: a.description,
          category: a.category,
          standing: standingOf(latest),
          amountMinor: latest ? latest.amountMinor.toString() : null,
          valuedOn: latest?.valuedOn ?? null,
          basis: latest?.basis ?? null,
        };
      })
      .sort((x, y) => Number(x.amountMinor === null) - Number(y.amountMinor === null) || x.description.localeCompare(y.description));
  }
}
