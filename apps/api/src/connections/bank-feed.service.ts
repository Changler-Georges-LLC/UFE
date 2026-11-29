import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { and, eq, isNull, notExists, sql } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { Database, DB } from '../db/database';
import { accounts, connectionFacts, providerAccountLinks, spaces, statementLines } from '../db/schema';

/**
 * E24 / US-109: a connected bank's transactions, put up as statement lines on the account they are linked
 * to — proposals for the owner to confirm, never entries (FR-244). The same provider transaction is one
 * line however often it is read (FR-245), and a repeat under another reference is not fed twice. A fee the
 * provider netted from a payment is its own line beside the payment's full amount (FR-250).
 */
@Injectable()
export class BankFeedService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  /** Feeds what each link of a connection has not fed yet. Business books only: reconciliation is theirs. */
  async feed(connectionId: string): Promise<{ lines: number }> {
    const links = await this.db
      .select({ link: providerAccountLinks, currency: accounts.currency })
      .from(providerAccountLinks)
      .innerJoin(accounts, eq(accounts.id, providerAccountLinks.accountId))
      .innerJoin(spaces, eq(spaces.id, providerAccountLinks.spaceId))
      .where(and(eq(providerAccountLinks.connectionId, connectionId), eq(spaces.kind, 'business')));
    let lines = 0;
    for (const { link, currency } of links) {
      const facts = await this.db
        .select()
        .from(connectionFacts)
        .where(
          and(
            eq(connectionFacts.connectionId, connectionId),
            eq(connectionFacts.accountRef, link.accountRef),
            eq(connectionFacts.scope, 'transactions'),
            isNull(connectionFacts.duplicateOf),
            notExists(this.db.select({ one: sql`1` }).from(statementLines).where(eq(statementLines.factId, connectionFacts.id))),
          ),
        );
      const rows = facts.flatMap((f) => {
        const p = f.payload as { date?: string; amountMinor?: string; feeMinor?: string; currency?: string; description?: string; status?: string };
        // Only what can stand on this account as it is: its own currency, a date, a movement.
        if (!p.date || !p.amountMinor || p.currency !== currency) return [];
        // FR-246: a pending authorisation is a hold, never a movement to confirm; it is shown apart.
        if (p.status === 'pending') return [];
        const fee = p.feeMinor ? BigInt(p.feeMinor) : 0n;
        const gross = BigInt(p.amountMinor) + fee;
        const base = { spaceId: link.spaceId, accountId: link.accountId, postedOn: p.date, reference: f.providerRef, factId: f.id, actorUserId: link.linkedBy, createdAt: this.clock.now() };
        const key = (part: string) => `provider:${createHash('sha256').update(`${f.id}:${part}`).digest('hex').slice(0, 32)}`;
        const out = [];
        if (gross !== 0n) out.push({ ...base, rowKey: key('movement'), description: p.description ?? f.providerRef, amountMinor: gross, providerPart: 'movement' as const });
        if (fee !== 0n) out.push({ ...base, rowKey: key('fee'), description: `Comisión · ${p.description ?? f.providerRef}`, amountMinor: -fee, providerPart: 'fee' as const });
        return out;
      });
      if (rows.length === 0) continue;
      const written = await this.db.insert(statementLines).values(rows).onConflictDoNothing().returning({ id: statementLines.id });
      lines += written.length;
    }
    return { lines };
  }
}
