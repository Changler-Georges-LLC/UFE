import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { NetWorthService, NetWorthView } from '../assets/net-worth.service';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, combinedLinks, User } from '../db/schema';
import { SpacesService, SpaceView } from '../spaces/spaces.service';

export interface SideView {
  /** Each space on this side, with its own figure and how complete it is. */
  spaces: { spaceId: string; kind: SpaceView['kind']; name: string | null; assetsMinor: string; liabilitiesMinor: string; netMinor: string; unvalued: number }[];
  assetsMinor: string;
  liabilitiesMinor: string;
  netMinor: string;
}

export interface EliminationView {
  linkId: string;
  description: string;
  householdSpaceId: string;
  businessSpaceId: string;
  /** The household's claim on the business, and the business's debt to the household, as each records it. */
  householdMinor: string;
  businessMinor: string;
  /** What is set aside on both sides: the smaller of the two; a gap between them is shown, never smoothed. */
  eliminatedMinor: string;
  differenceMinor: string;
}

export interface CombinedView {
  asOf: string;
  from: string;
  /**
   * FR-300: never one number — the household, the business and the eliminations, each its own figure;
   * the combined lines below are their sum, and say so.
   */
  household: SideView;
  business: SideView;
  eliminations: { items: EliminationView[]; totalMinor: string };
  combined: { assetsMinor: string; liabilitiesMinor: string; netMinor: string };
  /**
   * US-128 / AC-30.1: money between them in the period, read from the business's side only — what the
   * owner took out and what they put in — so each drawing appears once.
   */
  between: { businessSpaceId: string; name: string | null; drawnMinor: string; putInMinor: string }[];
  /** Put in less taken out: what the businesses cost the household in the period (negative: what they gave it). */
  costToHouseholdMinor: string;
}

/**
 * E30 / US-128 / FR-299–FR-301, AC-30.1, AC-30.2: the household and the business seen together — worked
 * out now from the spaces this person may read, never stored. A business they cannot read is simply not
 * there, and nothing hints it exists. Nothing here moves money between them (FR-301): it only reads.
 */
@Injectable()
export class CombinedService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly netWorth: NetWorthService,
  ) {}

  async view(userId: string, asOf?: string, from?: string): Promise<CombinedView> {
    const mine = await this.spaces.listForUser(userId);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: mine[0]?.timezone ?? 'America/Santo_Domingo' }).format(this.clock.now());
    const date = asOf ?? today;
    const start = from ?? `${date.slice(0, 4)}-01-01`;
    if (date > today) throw new AppError(HttpStatus.BAD_REQUEST, 'as_of_in_future', 'A combined view is of today or a day before.');
    if (start > date) throw new AppError(HttpStatus.BAD_REQUEST, 'period_invalid', 'The period starts on or before its end.');
    // AC-30.2: only spaces this person reads the books of — a business they cannot read is not counted, named or hinted at.
    const readable: { space: SpaceView; nw: NetWorthView }[] = [];
    for (const s of mine) {
      try {
        readable.push({ space: s, nw: await this.netWorth.compute(userId, s.id, date) });
      } catch (err) {
        if (err instanceof AppError && [HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND].includes(err.getStatus())) continue;
        throw err;
      }
    }
    const side = (pick: (k: SpaceView['kind']) => boolean): SideView => {
      const list = readable.filter((r) => pick(r.space.kind));
      const sum = (f: (r: (typeof list)[number]) => string) => list.reduce((t, r) => t + BigInt(f(r)), 0n);
      return {
        spaces: list.map((r) => ({
          spaceId: r.space.id,
          kind: r.space.kind,
          name: r.space.name,
          assetsMinor: r.nw.assetsMinor,
          liabilitiesMinor: r.nw.liabilitiesMinor,
          netMinor: r.nw.netWorthMinor,
          unvalued: r.nw.coverage.unvalued,
        })),
        assetsMinor: sum((r) => r.nw.assetsMinor).toString(),
        liabilitiesMinor: sum((r) => r.nw.liabilitiesMinor).toString(),
        netMinor: sum((r) => r.nw.netWorthMinor).toString(),
      };
    };
    const household = side((k) => k !== 'business');
    const business = side((k) => k === 'business');
    const readableIds = new Set(readable.map((r) => r.space.id));

    // FR-300: declared claims between them, set aside on both sides — only where both sides can be read.
    const links = (await this.db.select().from(combinedLinks).where(eq(combinedLinks.ownerUserId, userId)).orderBy(asc(combinedLinks.createdAt))).filter(
      (l) => readableIds.has(l.householdEntityId) && readableIds.has(l.businessEntityId),
    );
    const items: EliminationView[] = [];
    for (const l of links) {
      const h = await this.balance(l.householdAccountId, date);
      const b = await this.balance(l.businessAccountId, date);
      const eliminated = h < b ? h : b;
      items.push({
        linkId: l.id,
        description: l.description,
        householdSpaceId: l.householdEntityId,
        businessSpaceId: l.businessEntityId,
        householdMinor: h.toString(),
        businessMinor: b.toString(),
        eliminatedMinor: (eliminated > 0n ? eliminated : 0n).toString(),
        differenceMinor: (h - b).toString(),
      });
    }
    const eliminated = items.reduce((t, i) => t + BigInt(i.eliminatedMinor), 0n);
    const assets = BigInt(household.assetsMinor) + BigInt(business.assetsMinor) - eliminated;
    const liabilities = BigInt(household.liabilitiesMinor) + BigInt(business.liabilitiesMinor) - eliminated;

    // US-128 / AC-30.1: drawings and capital, read once — from each business's own equity accounts.
    const between: CombinedView['between'] = [];
    for (const b of business.spaces) {
      const r = (
        await this.db.execute(sql`
          select coalesce(sum(case when a.template_key = 'owner_drawings' then (case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end) end), 0)::text as drawn,
                 coalesce(sum(case when a.template_key = 'owner_capital' then (case when l.direction = 'credit' then l.amount_minor else -l.amount_minor end) end), 0)::text as put_in
            from journal_lines l join accounts a on a.id = l.account_id join journal_entries e on e.id = l.entry_id
           where a.space_id = ${b.spaceId} and a.template_key in ('owner_drawings', 'owner_capital')
             and e.entry_date between ${start}::date and ${date}::date
             -- An opening balance is the business's starting point, not money put in during the period.
             and e.idempotency_key not like '%:opening'
        `)
      ).rows[0] as { drawn: string; put_in: string };
      between.push({ businessSpaceId: b.spaceId, name: b.name, drawnMinor: r.drawn, putInMinor: r.put_in });
    }
    const cost = between.reduce((t, x) => t + BigInt(x.putInMinor) - BigInt(x.drawnMinor), 0n);

    return {
      asOf: date,
      from: start,
      household,
      business,
      eliminations: { items, totalMinor: eliminated.toString() },
      combined: { assetsMinor: assets.toString(), liabilitiesMinor: liabilities.toString(), netMinor: (assets - liabilities).toString() },
      between,
      costToHouseholdMinor: cost.toString(),
    };
  }

  /** FR-300: a claim the person declares between a household account and a business account. */
  async link(user: User, input: { householdAccountId: string; businessAccountId: string; description: string }): Promise<CombinedView> {
    const [h] = await this.db.select().from(accounts).where(eq(accounts.id, input.householdAccountId));
    const [b] = await this.db.select().from(accounts).where(eq(accounts.id, input.businessAccountId));
    if (!h || !b) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'No such account.');
    const hs = await this.readable(user.id, h.spaceId);
    const bs = await this.readable(user.id, b.spaceId);
    if (hs.kind === 'business' || bs.kind !== 'business') throw new AppError(HttpStatus.BAD_REQUEST, 'link_sides', 'One side is the household’s, the other a business’s.');
    if (h.isGroup || b.isGroup) throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'Choose an account, not a group.');
    try {
      await this.db.insert(combinedLinks).values({
        ownerUserId: user.id,
        householdEntityId: hs.id,
        householdAccountId: h.id,
        businessEntityId: bs.id,
        businessAccountId: b.id,
        description: input.description.trim(),
        createdAt: this.clock.now(),
      });
    } catch (err) {
      const code = (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
      if (code === '23505') throw new AppError(HttpStatus.CONFLICT, 'link_exists', 'Those two accounts are already linked.');
      throw err;
    }
    return this.view(user.id);
  }

  private async readable(userId: string, spaceId: string): Promise<SpaceView> {
    try {
      return await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    } catch {
      // A space the person cannot read looks exactly like one that does not exist.
      throw new AppError(HttpStatus.BAD_REQUEST, 'account_not_found', 'No such account.');
    }
  }

  /** An account's balance at a date, on its normal side: an asset as held, a liability as owed. */
  private async balance(accountId: string, date: string): Promise<bigint> {
    const r = (
      await this.db.execute(sql`
        select a.type, coalesce(sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end), 0)::text as net
          from accounts a left join journal_lines l on l.account_id = a.id
          left join journal_entries e on e.id = l.entry_id and e.entry_date <= ${date}::date
         where a.id = ${accountId} and (l.id is null or e.id is not null)
         group by a.type
      `)
    ).rows[0] as { type: string; net: string } | undefined;
    if (!r) return 0n;
    const net = BigInt(r.net);
    return r.type === 'asset' || r.type === 'expense' ? net : -net;
  }
}
