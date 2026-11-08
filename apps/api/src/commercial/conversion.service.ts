import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { promotions } from '../db/schema';

/** DEC-18 / the release gate: ≥ 8% of activated users convert, on a cohort of 100+, over 60 days, at a real price. */
export const GATE = { threshold: 0.08, minActivated: 100, windowDays: 60 } as const;

const TZ = 'America/Santo_Domingo';

export interface CohortReport {
  /** The signup month, in Dominican time. */
  cohort: string;
  startsOn: string;
  /** The last day a conversion of this cohort counts: 60 days after its last signup day. */
  measuredThrough: string;
  users: number;
  activated: number;
  priceViewers: number;
  paywallUsers: number;
  paywallByCapability: Record<string, number>;
  offersByCadence: Record<string, number>;
  checkoutsByCadence: Record<string, number>;
  converted: number;
  convertedByCadence: Record<string, number>;
  /** Of activated users. */
  conversionRate: number | null;
  /** FR-160: a promotion ran during it — void, and to be run again. */
  void: boolean;
  voidedBy: string[];
  rerunRequired: boolean;
  /** Prices still placeholders (DEC-17): a cohort that bought at them says nothing about a real price. */
  placeholderPrices: boolean;
  gate: { measurable: boolean; passes: boolean | null; reasons: string[] };
}

/**
 * US-080 / FR-159, FR-160: which cadence and which paywall convert, per signup cohort — measured, never
 * guessed. A cohort is only judged against the gate when it is big enough, old enough, untouched by a
 * promotion, and bought at real prices.
 */
@Injectable()
export class ConversionService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  async promote(input: { name: string; startsOn: string; endsOn: string }): Promise<{ id: string }> {
    if (input.endsOn < input.startsOn) throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'A promotion ends on or after it starts.');
    const [row] = await this.db.insert(promotions).values({ ...input, createdAt: this.clock.now() }).returning({ id: promotions.id });
    return row!;
  }

  async report(): Promise<CohortReport[]> {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(this.clock.now());
    const rows = (
      await this.db.execute(sql`
        with members as (
          select u.id, to_char(u.created_at at time zone ${TZ}, 'YYYY-MM') as cohort, (u.created_at at time zone ${TZ})::date as joined
            from users u where u.email_verified_at is not null or u.deleted_at is not null
        ),
        activity as (
          select m.id, m.cohort,
                 exists (select 1 from journal_entries e where e.actor_user_id = m.id) as activated,
                 exists (select 1 from commercial_events c where c.user_id = m.id and c.kind = 'price_page_view') as viewed,
                 exists (select 1 from commercial_events c where c.user_id = m.id and c.kind = 'paywall_hit') as walled,
                 (select c.cadence from commercial_events c
                   where c.user_id = m.id and c.kind = 'conversion' and (c.at at time zone ${TZ})::date <= m.joined + ${GATE.windowDays}::int
                   order by c.at limit 1) as converted_cadence
            from members m
        )
        select cohort,
               count(*)::int as users,
               count(*) filter (where activated)::int as activated,
               count(*) filter (where viewed)::int as price_viewers,
               count(*) filter (where walled)::int as paywall_users,
               count(*) filter (where activated and converted_cadence is not null)::int as converted
          from activity group by cohort order by cohort
      `)
    ).rows as { cohort: string; users: number; activated: number; price_viewers: number; paywall_users: number; converted: number }[];

    const tally = async (kind: string, column: 'capability' | 'cadence', cohort: string): Promise<Record<string, number>> => {
      const r = (
        await this.db.execute(sql`
          select ${sql.raw(`c.${column}`)} as k, count(distinct c.user_id)::int as n
            from commercial_events c join users u on u.id = c.user_id
           where c.kind = ${kind} and to_char(u.created_at at time zone ${TZ}, 'YYYY-MM') = ${cohort} and ${sql.raw(`c.${column}`)} is not null
           group by 1 order by 1
        `)
      ).rows as { k: string; n: number }[];
      return Object.fromEntries(r.map((x) => [x.k, x.n]));
    };
    const promos = await this.db.select().from(promotions);

    const out: CohortReport[] = [];
    for (const r of rows) {
      const [y, m] = r.cohort.split('-').map(Number) as [number, number];
      const startsOn = `${r.cohort}-01`;
      const lastDay = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const measuredThrough = new Date(Date.parse(`${lastDay}T00:00:00Z`) + GATE.windowDays * 86_400_000).toISOString().slice(0, 10);
      const voidedBy = promos.filter((p) => p.startsOn <= measuredThrough && p.endsOn >= startsOn).map((p) => p.name);
      const placeholder = Number(
        (
          (
            await this.db.execute(sql`
              select count(*)::int as n from commercial_events c join users u on u.id = c.user_id join plan_catalogues k on k.version = c.catalogue_version
               where c.kind in ('checkout', 'conversion') and k.placeholder and to_char(u.created_at at time zone ${TZ}, 'YYYY-MM') = ${r.cohort}
            `)
          ).rows[0] as { n: number }
        ).n,
      ) > 0;
      const reasons: string[] = [];
      if (r.activated < GATE.minActivated) reasons.push('too_small');
      if (today <= measuredThrough) reasons.push('window_open');
      if (voidedBy.length) reasons.push('promotion');
      if (placeholder) reasons.push('placeholder_prices');
      const rate = r.activated ? r.converted / r.activated : null;
      out.push({
        cohort: r.cohort,
        startsOn,
        measuredThrough,
        users: r.users,
        activated: r.activated,
        priceViewers: r.price_viewers,
        paywallUsers: r.paywall_users,
        paywallByCapability: await tally('paywall_hit', 'capability', r.cohort),
        offersByCadence: await tally('offer_view', 'cadence', r.cohort),
        checkoutsByCadence: await tally('checkout', 'cadence', r.cohort),
        converted: r.converted,
        convertedByCadence: await tally('conversion', 'cadence', r.cohort),
        conversionRate: rate,
        void: voidedBy.length > 0,
        voidedBy,
        rerunRequired: voidedBy.length > 0,
        placeholderPrices: placeholder,
        gate: { measurable: reasons.length === 0, passes: reasons.length === 0 && rate !== null ? rate >= GATE.threshold : null, reasons },
      });
    }
    return out;
  }
}
