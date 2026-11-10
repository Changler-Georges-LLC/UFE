import { Inject, Injectable } from '@nestjs/common';
import { type Capability, CAPABILITY_KINDS, PLAN_CAPABILITIES } from '@ufe/shared';
import { sql } from 'drizzle-orm';
import { Database, DB } from '../db/database';
import { SpacesService } from '../spaces/spaces.service';
import { EntitlementsService, SpacePlanView } from './entitlements.service';

/** What each capability is made of, as the records it adds: counted to say what a downgrade keeps. */
const RECORDS: Record<Capability, readonly { kind: string; table: string; scope?: string }[]> = {
  business: [
    { kind: 'sales', table: 'sales' },
    { kind: 'customers', table: 'customers' },
    { kind: 'supplier_bills', table: 'supplier_bills' },
    { kind: 'suppliers', table: 'suppliers' },
    { kind: 'items', table: 'items' },
    { kind: 'petty_cash_funds', table: 'petty_cash_funds' },
    { kind: 'reconciliations', table: 'reconciliations' },
    { kind: 'period_closes', table: 'period_closes' },
    { kind: 'fixed_assets', table: 'fixed_assets' },
    { kind: 'accrual_items', table: 'accrual_items' },
    { kind: 'fx_revaluations', table: 'fx_revaluations' },
    { kind: 'dimension_values', table: 'dimension_values' },
    { kind: 'commitments', table: 'commitments' },
    { kind: 'item_classes', table: 'item_classes' },
    { kind: 'landed_costs', table: 'landed_costs' },
    { kind: 'stock_transfers', table: 'stock_transfers' },
    { kind: 'stock_counts', table: 'stock_counts' },
  ],
  imports: [
    { kind: 'import_batches', table: 'import_batches' },
    { kind: 'statement_imports', table: 'statement_imports' },
  ],
  documents: [{ kind: 'attachments', table: 'attachments' }],
  budgets: [{ kind: 'budgets', table: 'budgets' }],
  goals: [{ kind: 'goals', table: 'goals' }],
  assets: [{ kind: 'assets', table: 'assets' }],
  dependents: [{ kind: 'dependents', table: 'dependents' }],
  household: [
    { kind: 'member_advances', table: 'member_advances' },
    { kind: 'member_contributions', table: 'member_contributions' },
  ],
  members: [],
};

export interface DowngradeReport {
  plan: SpacePlanView;
  /** Everything recorded with the paid plan: kept, readable and exportable — only adding more stops. */
  kept: { capability: Capability; kind: string; count: number }[];
  /** FR-157: what a downgrade asks of the person, if anything. Gratis is a household (or business) of one. */
  members: { others: number; canInvite: boolean };
  deletes: 0;
}

/**
 * US-078 / FR-157, AC-14.4: a downgrade is not a deletion. What the paid plan added stays, readable;
 * new records of that kind are refused; and the one thing Gratis has less room for — other people in
 * the space — is named, never removed for the person.
 */
@Injectable()
export class DowngradeService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly spaces: SpacesService,
    private readonly entitlements: EntitlementsService,
  ) {}

  async report(userId: string, spaceId: string): Promise<DowngradeReport> {
    await this.spaces.requireMembership(userId, spaceId);
    const plan = await this.entitlements.view(spaceId);
    const kept: DowngradeReport['kept'] = [];
    for (const capability of PLAN_CAPABILITIES[plan.paidPlan]) {
      if (!CAPABILITY_KINDS[capability].includes(plan.kind)) continue;
      for (const r of RECORDS[capability]) {
        // Table names come from the list above, never from a request.
        const n = Number(((await this.db.execute(sql.raw(`select count(*)::int as n from "${r.table}" where space_id = '${spaceId}'`))).rows[0] as { n: number }).n);
        if (n > 0) kept.push({ capability, kind: r.kind, count: n });
      }
    }
    const others = Number(
      ((await this.db.execute(sql`select count(*)::int as n from memberships where space_id = ${spaceId} and status = 'active' and user_id <> ${userId}`)).rows[0] as { n: number }).n,
    );
    return { plan, kept, members: { others, canInvite: plan.capabilities.includes('members') }, deletes: 0 };
  }
}
