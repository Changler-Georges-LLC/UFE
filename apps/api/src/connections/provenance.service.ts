import { BankFeedService } from './bank-feed.service';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type ConflictDecision, freshnessOf } from '@ufe/shared';
import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { accounts, connectionFacts, connections, figureConflictDecisions, journalEntries, journalLines, providerAccountLinks } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { ConnectionsService } from './connections.service';

/** US-108 / FR-243: a transaction as the provider supplied it, with any repeats of it named beside it. */
export interface ProviderTransaction {
  id: string;
  connectionId: string;
  provider: string;
  providerRef: string;
  accountRef: string;
  date: string;
  amountMinor: string;
  currency: string;
  description: string;
  fetchedAt: string;
  freshUntil: string;
  label: 'verified' | 'stale';
  duplicates: { id: string; providerRef: string; fetchedAt: string }[];
}

/** One side of a comparison: the figure, where it came from, its label, and the day it is for. */
interface Side {
  amountMinor: string;
  label: 'verified' | 'stale' | 'computed';
  source: string;
  asOf: string;
}

/** US-108 / FR-241, FR-242: a linked bank account beside the books' account — and, if they disagree, what each would mean. */
export interface Comparison {
  link: {
    id: string;
    connectionId: string;
    accountRef: string;
    accountId: string;
    accountName: string;
  };
  providerFactId: string;
  provider: Side & { fetchedAt: string; freshUntil: string };
  mine: Side;
  differenceMinor: string;
  agrees: boolean;
  /** FR-242: the financial effect of each version being the right one. */
  effects: {
    /** The bank is right: the books are off by this much, and the account would read this. */
    providerCorrect: { correctionMinor: string; balanceMinor: string };
    /** The books are right: nothing in them changes; the bank's figure is off by this much. */
    mineCorrect: {
      correctionMinor: '0';
      bankOffByMinor: string;
      balanceMinor: string;
    };
  };
  /** The decision taken on exactly these figures, if any — a new figure on either side reopens it. */
  decision: {
    decision: ConflictDecision;
    note: string | null;
    decidedAt: string;
  } | null;
  /** Open: they disagree and nobody has decided on these figures. */
  open: boolean;
}

@Injectable()
export class ProvenanceService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly connections: ConnectionsService,
    private readonly feed: BankFeedService,
  ) {}

  /**
   * FR-243, AC-23.4: what providers sent as transactions, newest first — each once. A repeat under another
   * reference is not dropped: it is listed under the one it repeats, by its own reference.
   */
  async transactions(userId: string, spaceId: string, limit = 50): Promise<ProviderTransaction[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const originals = await this.db
      .select()
      .from(connectionFacts)
      .where(and(eq(connectionFacts.spaceId, spaceId), eq(connectionFacts.scope, 'transactions'), isNull(connectionFacts.duplicateOf)))
      .orderBy(desc(connectionFacts.fetchedAt), desc(sql`${connectionFacts.payload}->>'date'`), asc(connectionFacts.providerRef))
      .limit(limit);
    const repeats = await this.db
      .select({
        id: connectionFacts.id,
        of: connectionFacts.duplicateOf,
        ref: connectionFacts.providerRef,
        fetchedAt: connectionFacts.fetchedAt,
      })
      .from(connectionFacts)
      .where(and(eq(connectionFacts.spaceId, spaceId), eq(connectionFacts.scope, 'transactions'), isNotNull(connectionFacts.duplicateOf)))
      .orderBy(asc(connectionFacts.fetchedAt));
    const now = this.clock.now();
    return originals.map((f) => {
      const p = f.payload as {
        date: string;
        amountMinor: string;
        currency: string;
        description: string;
      };
      return {
        id: f.id,
        connectionId: f.connectionId,
        provider: f.provider,
        providerRef: f.providerRef,
        accountRef: f.accountRef,
        date: p.date,
        amountMinor: String(p.amountMinor),
        currency: p.currency,
        description: p.description,
        fetchedAt: f.fetchedAt.toISOString(),
        freshUntil: f.freshUntil.toISOString(),
        label: freshnessOf(f, now).label,
        duplicates: repeats
          .filter((r) => r.of === f.id)
          .map((r) => ({
            id: r.id,
            providerRef: r.ref,
            fetchedAt: r.fetchedAt.toISOString(),
          })),
      };
    });
  }

  /** FR-241: "this bank account is my account X". Changes nothing in either; it only lets them be compared. */
  async link(userId: string, spaceId: string, connectionId: string, accountRef: string, accountId: string): Promise<void> {
    await this.spaces.requirePermission(userId, spaceId, 'space.connections');
    const [c] = await this.db
      .select({ id: connections.id })
      .from(connections)
      .where(and(eq(connections.id, connectionId), eq(connections.spaceId, spaceId)));
    if (!c) throw new AppError(HttpStatus.NOT_FOUND, 'connection_not_found', 'No such connection.');
    const [seen] = await this.db
      .select({ id: connectionFacts.id })
      .from(connectionFacts)
      .where(and(eq(connectionFacts.connectionId, connectionId), eq(connectionFacts.accountRef, accountRef)))
      .limit(1);
    if (!seen) throw new AppError(HttpStatus.NOT_FOUND, 'provider_account_not_found', 'This connection has brought nothing from that account.');
    const [a] = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, accountId), eq(accounts.spaceId, spaceId)));
    if (!a || a.isGroup || a.archivedAt || a.type !== 'asset' || !a.moneyKind) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'account_not_linkable', 'Only an open money account of this space can stand for a bank account.');
    }
    await this.db.transaction(async (tx) => {
      await tx.delete(providerAccountLinks).where(and(eq(providerAccountLinks.connectionId, connectionId), eq(providerAccountLinks.accountRef, accountRef)));
      const [taken] = await tx.select({ id: providerAccountLinks.id }).from(providerAccountLinks).where(eq(providerAccountLinks.accountId, accountId));
      if (taken) throw new AppError(HttpStatus.CONFLICT, 'account_already_linked', 'That account already stands for another bank account.');
      await tx.insert(providerAccountLinks).values({
        spaceId,
        connectionId,
        accountRef,
        accountId,
        linkedBy: userId,
        linkedAt: this.clock.now(),
      });
    });
    // E24: what this bank account already brought is put up for the owner to confirm.
    await this.feed.feed(connectionId);
  }

  async unlink(userId: string, spaceId: string, connectionId: string, accountRef: string): Promise<void> {
    await this.spaces.requirePermission(userId, spaceId, 'space.connections');
    await this.db
      .delete(providerAccountLinks)
      .where(and(eq(providerAccountLinks.spaceId, spaceId), eq(providerAccountLinks.connectionId, connectionId), eq(providerAccountLinks.accountRef, accountRef)));
  }

  /**
   * FR-241, FR-242, AC-23.2: each linked account, the provider's latest balance beside the books' balance on
   * the same day — both kept, each with its source and label, and, where they differ, what each would mean.
   */
  async comparisons(userId: string, spaceId: string): Promise<Comparison[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const links = await this.db
      .select({ link: providerAccountLinks, name: accounts.name })
      .from(providerAccountLinks)
      .innerJoin(accounts, eq(accounts.id, providerAccountLinks.accountId))
      .where(eq(providerAccountLinks.spaceId, spaceId))
      .orderBy(asc(providerAccountLinks.linkedAt));
    if (links.length === 0) return [];
    const balances = await this.connections.balances(userId, spaceId);
    const out: Comparison[] = [];
    for (const { link, name } of links) {
      const bank = balances.find((b) => b.connectionId === link.connectionId && b.account.ref === link.accountRef);
      if (!bank) continue;
      const [fact] = await this.db
        .select({ id: connectionFacts.id })
        .from(connectionFacts)
        .where(and(eq(connectionFacts.connectionId, link.connectionId), eq(connectionFacts.scope, 'balances'), eq(connectionFacts.accountRef, link.accountRef)))
        .orderBy(desc(connectionFacts.fetchedAt))
        .limit(1);
      const mine = await this.bookBalance(link.accountId, bank.asOf);
      const theirs = BigInt(bank.amountMinor);
      const diff = theirs - mine;
      const [last] = await this.db
        .select()
        .from(figureConflictDecisions)
        .where(and(eq(figureConflictDecisions.connectionId, link.connectionId), eq(figureConflictDecisions.accountRef, link.accountRef)))
        .orderBy(desc(figureConflictDecisions.decidedAt))
        .limit(1);
      // A decision holds for the figures it was taken on; a new figure on either side reopens the question.
      const decision =
        last && last.providerFactId === fact!.id && last.mineAmountMinor === mine
          ? {
              decision: last.decision,
              note: last.note,
              decidedAt: last.decidedAt.toISOString(),
            }
          : null;
      out.push({
        link: {
          id: link.id,
          connectionId: link.connectionId,
          accountRef: link.accountRef,
          accountId: link.accountId,
          accountName: name ?? '',
        },
        providerFactId: fact!.id,
        provider: {
          amountMinor: bank.amountMinor,
          label: bank.label,
          source: bank.provider.name,
          asOf: bank.asOf,
          fetchedAt: bank.fetchedAt,
          freshUntil: bank.freshUntil,
        },
        mine: {
          amountMinor: mine.toString(),
          label: 'computed',
          source: 'entries',
          asOf: bank.asOf,
        },
        differenceMinor: diff.toString(),
        agrees: diff === 0n,
        effects: {
          providerCorrect: {
            correctionMinor: diff.toString(),
            balanceMinor: theirs.toString(),
          },
          mineCorrect: {
            correctionMinor: '0',
            bankOffByMinor: (-diff).toString(),
            balanceMinor: mine.toString(),
          },
        },
        decision,
        open: diff !== 0n && !decision,
      });
    }
    return out;
  }

  /** FR-240: deciding records both figures, sources and labels as they stood — the provider's fact is never touched. */
  async decide(
    userId: string,
    spaceId: string,
    input: {
      linkId: string;
      providerFactId: string;
      decision: ConflictDecision;
      note: string | null;
    },
  ): Promise<Comparison> {
    await this.spaces.requirePermission(userId, spaceId, 'space.connections');
    const current = (await this.comparisons(userId, spaceId)).find((c) => c.link.id === input.linkId);
    if (!current) throw new AppError(HttpStatus.NOT_FOUND, 'link_not_found', 'No such linked account.');
    if (current.agrees) throw new AppError(HttpStatus.CONFLICT, 'no_conflict', 'The two figures agree: there is nothing to decide.');
    if (current.providerFactId !== input.providerFactId) {
      throw new AppError(HttpStatus.CONFLICT, 'conflict_changed', 'A newer figure arrived since this was shown: look again before deciding.');
    }
    await this.db.insert(figureConflictDecisions).values({
      spaceId,
      connectionId: current.link.connectionId,
      accountRef: current.link.accountRef,
      accountId: current.link.accountId,
      providerFactId: current.providerFactId,
      providerAmountMinor: BigInt(current.provider.amountMinor),
      providerLabel: current.provider.label as 'verified' | 'stale',
      mineAmountMinor: BigInt(current.mine.amountMinor),
      mineLabel: 'computed',
      asOf: current.provider.asOf,
      decision: input.decision,
      note: input.note,
      decidedBy: userId,
      decidedAt: this.clock.now(),
    });
    return (await this.comparisons(userId, spaceId)).find((c) => c.link.id === input.linkId)!;
  }

  /** The books' balance of one money account at the end of a day, from its entries — as the person sees it. */
  private async bookBalance(accountId: string, asOf: string): Promise<bigint> {
    const [row] = await this.db
      .select({
        net: sql<string>`coalesce(sum(case when ${journalLines.direction} = 'debit' then ${journalLines.amountMinor} else -${journalLines.amountMinor} end), 0)::text`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(and(eq(journalLines.accountId, accountId), sql`${journalEntries.entryDate} <= ${asOf}`));
    return BigInt(row?.net ?? '0');
  }
}
