import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CADENCES, type Cadence, NEVER_GATED, type Plan, PLAN_CAPABILITIES, PLANS, type Capability } from '@ufe/shared';
import { and, desc, eq } from 'drizzle-orm';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { planCatalogues, planPrices } from '../db/schema';

export interface CatalogueView {
  version: number;
  market: string;
  currency: string;
  placeholder: boolean;
  plans: { plan: Plan; unlocks: Capability[]; prices: { cadence: Cadence; amountMinor: string }[] }[];
  neverGated: string[];
}

/** E14 / FR-149, FR-150: the latest catalogue for a market — each plan, what it unlocks, every cadence's price. */
@Injectable()
export class CatalogueService {
  constructor(@Inject(DB) private readonly db: Database) {}

  async current(market: string): Promise<CatalogueView> {
    const [cat] = await this.db.select().from(planCatalogues).where(eq(planCatalogues.market, market.toUpperCase())).orderBy(desc(planCatalogues.version)).limit(1);
    if (!cat) throw new AppError(HttpStatus.NOT_FOUND, 'market_not_found', 'No plans for this market.');
    const prices = await this.db.select().from(planPrices).where(and(eq(planPrices.version, cat.version)));
    return {
      version: cat.version,
      market: cat.market,
      currency: cat.currency,
      placeholder: cat.placeholder,
      plans: PLANS.map((plan) => ({
        plan,
        unlocks: [...PLAN_CAPABILITIES[plan]],
        prices: CADENCES.flatMap((cadence) => {
          const p = prices.find((x) => x.plan === plan && x.cadence === cadence);
          return p ? [{ cadence, amountMinor: p.amountMinor.toString() }] : [];
        }),
      })),
      neverGated: [...NEVER_GATED],
    };
  }
}
