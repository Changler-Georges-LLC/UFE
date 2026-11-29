import { BankFeedService } from './bank-feed.service';
import type { FetchResult } from './connection-provider';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type AccountHolder, CONNECTION_SCOPES, type ConnectionActor, FRESHNESS_HOURS, freshnessOf, holderFor, type ConnectionMonths, type ConnectionScope, type ConnectionStatus, CONSENT_NOTICE_VERSION, type UserRevokeReason } from '@ufe/shared';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { can } from '../authz/permissions';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { connectionAccountReads, connectionCredentials, connectionEvents, connectionFacts, connections, memberships, type Role, users } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { ConnectionProviders, type ProviderInfo, type SuppliedFact } from './connection-provider';

export interface ConsentNotice {
  /** FR-228: the version recorded with the consent; a connection is refused if it is not the one shown. */
  version: string;
  /** Who asks: UFE, for this space, reading from this provider. */
  provider: { key: string; name: string; kind: 'bank' | 'payments'; testMode: boolean };
  space: { id: string; kind: string; name: string | null };
  /** US-106 / FR-233: whose accounts — a business space reads business accounts only; any other, personal ones only. */
  holder: AccountHolder;
  /** What will be read — and so, what is stored: nothing else. */
  scopes: ConnectionScope[];
  /** How often. */
  frequency: 'daily';
  /** For how long (FR-230). */
  months: ConnectionMonths;
  expiresAt: string;
  /** Who can see what it brings: the people of this space who can read its books. */
  viewers: { email: string; role: Role }[];
}

export interface ConnectionView {
  id: string;
  provider: { key: string; name: string; kind: 'bank' | 'payments'; testMode: boolean };
  holder: AccountHolder;
  scopes: ConnectionScope[];
  status: ConnectionStatus;
  noticeVersion: string;
  consentedBy: string;
  consentedAt: string;
  months: number;
  expiresAt: string;
  /** AC-22.2: the notice changed since this consent — nothing is read until the person agrees again. */
  reconsentRequired: boolean;
  /** FR-236: how it stopped — who, why, when — when it has. */
  ended: { kind: 'revoked' | 'suspended'; actor: string; reason: string | null; at: string } | null;
  lastReadAt: string | null;
  facts: number;
  events: { kind: string; actor: string; actorEmail: string | null; noticeVersion: string; reason: string | null; at: string }[];
}

type Row = typeof connections.$inferSelect;

/** FR-249: how far back each read reaches before the last successful one. */
const OVERLAP_DAYS = 7;

/** Lower case, no accents, single spaces: how a description is compared. */
const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * US-108 / FR-243: what a transaction is — its account, day, amount and description — and which of its
 * kind it is in this read. Two identical coffees in one read are two; the same one sent again is one.
 */
function fingerprintOf(provider: string, fact: SuppliedFact, all: SuppliedFact[]): string {
  const p = fact.payload as { date?: string; amountMinor?: string; description?: string; status?: string };
  // E24 / FR-246: a pending authorisation is not the movement it may become — they never fold into one.
  const pending = p.status === 'pending' ? ['pending'] : [];
  const base = createHash('sha256').update(JSON.stringify([provider, fact.accountRef, p.date ?? '', p.amountMinor ?? '', fold(p.description ?? ''), ...pending])).digest('hex');
  const same = all.filter((f) => f.scope === 'transactions' && f.accountRef === fact.accountRef && JSON.stringify([(f.payload as typeof p).date, (f.payload as typeof p).amountMinor, fold((f.payload as typeof p).description ?? '')]) === JSON.stringify([p.date, p.amountMinor, fold(p.description ?? '')]));
  return `${base}#${same.indexOf(fact) + 1}`;
}

/** US-107: the latest balance a provider gave for one account — with how old it is, and whether it is still current. */
export interface ProviderBalance {
  connectionId: string;
  provider: { key: string; name: string; kind: 'bank' | 'payments'; testMode: boolean };
  connectionStatus: ConnectionStatus;
  account: { ref: string; name: string | null; type: string | null; last4: string | null };
  amountMinor: string;
  currency: string;
  /** The day the provider said it was the balance of. */
  asOf: string;
  fetchedAt: string;
  freshUntil: string;
  ageSeconds: number;
  /** FR-238: verified inside its window, stale past it — never verified when stale. */
  label: 'verified' | 'stale';
}

/**
 * E22 / US-104: a connection is consent made specific — one provider, one space, the scopes named,
 * for a stated time — given only after the person has seen who asks, what is read, how often, what is
 * kept, who sees it and how to stop (FR-227–FR-230, FR-233, FR-234; AC-22.1).
 */
@Injectable()
export class ConnectionsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly providers: ConnectionProviders,
    private readonly feed: BankFeedService,
  ) {}

  available(): readonly ProviderInfo[] {
    return this.providers.list();
  }

  /** FR-229: everything the consent screen states, from the request itself. */
  async notice(userId: string, spaceId: string, input: { provider: string; scopes: ConnectionScope[]; months: ConnectionMonths; expiresAt?: Date }): Promise<ConsentNotice> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'space.connections');
    const provider = this.provider(input.provider);
    const scopes = this.scopesOf(provider, input.scopes);
    const viewers = (
      await this.db
        .select({ email: users.email, role: memberships.role })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.spaceId, spaceId), eq(memberships.status, 'active')))
        .orderBy(asc(memberships.createdAt))
    ).filter((v) => can(v.role, 'ledger.read'));
    return {
      version: this.versionFor(provider),
      provider: { key: provider.key, name: provider.name, kind: provider.kind, testMode: provider.testMode },
      space: { id: space.id, kind: space.kind, name: space.name },
      holder: holderFor(space.kind),
      scopes,
      frequency: provider.frequency,
      months: input.months,
      expiresAt: (input.expiresAt ?? this.expiryFrom(this.clock.now(), input.months)).toISOString(),
      viewers,
    };
  }

  /** The person said yes to the notice they were shown — and only to that one. */
  async connect(userId: string, spaceId: string, input: { provider: string; scopes: ConnectionScope[]; months: ConnectionMonths; noticeVersion: string }): Promise<ConnectionView> {
    const notice = await this.notice(userId, spaceId, input);
    if (input.noticeVersion !== notice.version) {
      throw new AppError(HttpStatus.CONFLICT, 'notice_changed', 'The notice changed since it was shown: read it again before agreeing.', { noticeVersion: notice.version });
    }
    const now = this.clock.now();
    const expiresAt = new Date(notice.expiresAt);
    // The provider's grant first: no grant, no connection.
    const grant = await this.providers.authorize(notice.provider.key, { scopes: notice.scopes, expiresAt });
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(connections)
        .values({ spaceId, provider: notice.provider.key, holder: notice.holder, scopes: notice.scopes, status: 'active', noticeVersion: notice.version, consentedBy: userId, consentedAt: now, months: notice.months, expiresAt, createdAt: now })
        .returning({ id: connections.id });
      await tx.insert(connectionEvents).values({ spaceId, connectionId: row!.id, kind: 'consented', actor: 'user', actorUserId: userId, noticeVersion: notice.version, at: now });
      await tx.insert(connectionCredentials).values({ connectionId: row!.id, grant, createdAt: now });
      return row!.id;
    });
    return (await this.list(userId, spaceId)).find((c) => c.id === id)!;
  }

  /** Everyone in the space can see what is connected to it, by whom, and until when. */
  async list(userId: string, spaceId: string): Promise<ConnectionView[]> {
    await this.spaces.requirePermission(userId, spaceId, 'space.read');
    const rows = await this.db
      .select({ c: connections, by: users.email })
      .from(connections)
      .innerJoin(users, eq(users.id, connections.consentedBy))
      .where(eq(connections.spaceId, spaceId))
      .orderBy(desc(connections.createdAt));
    if (rows.length === 0) return [];
    const events = await this.db
      .select({ e: connectionEvents, email: users.email })
      .from(connectionEvents)
      .leftJoin(users, eq(users.id, connectionEvents.actorUserId))
      .where(inArray(connectionEvents.connectionId, rows.map((r) => r.c.id)))
      .orderBy(asc(connectionEvents.at));
    const read = await this.db
      .select({ id: connectionFacts.connectionId, n: sql<number>`count(*)::int`, last: sql<Date>`max(${connectionFacts.fetchedAt})` })
      .from(connectionFacts)
      .where(inArray(connectionFacts.connectionId, rows.map((r) => r.c.id)))
      .groupBy(connectionFacts.connectionId);
    const now = this.clock.now();
    return rows.map(({ c, by }) => {
      const provider = this.providers.list().find((p) => p.key === c.provider);
      const mine = events.filter(({ e }) => e.connectionId === c.id);
      const stop = [...mine].reverse().find(({ e }) => e.kind === 'revoked' || e.kind === 'suspended');
      const reconsentRequired = c.status === 'suspended' || (c.status === 'active' && (!provider || c.noticeVersion !== this.versionFor(provider)));
      const r = read.find((x) => x.id === c.id);
      return {
        id: c.id,
        provider: { key: c.provider, name: provider?.name ?? c.provider, kind: provider?.kind ?? 'bank', testMode: provider?.testMode ?? false },
        holder: c.holder,
        scopes: c.scopes,
        status: c.status === 'revoked' ? 'revoked' : c.expiresAt <= now ? 'expired' : reconsentRequired ? 'suspended' : 'active',
        noticeVersion: c.noticeVersion,
        consentedBy: by,
        consentedAt: c.consentedAt.toISOString(),
        months: c.months,
        expiresAt: c.expiresAt.toISOString(),
        reconsentRequired: reconsentRequired && c.status !== 'revoked' && c.expiresAt > now,
        ended:
          c.status === 'active' || !stop
            ? null
            : { kind: stop.e.kind as 'revoked' | 'suspended', actor: stop.e.actor, reason: stop.e.reason, at: stop.e.at.toISOString() },
        lastReadAt: r ? new Date(r.last).toISOString() : null,
        facts: r?.n ?? 0,
        events: mine.map(({ e, email }) => ({ kind: e.kind, actor: e.actor, actorEmail: email, noticeVersion: e.noticeVersion, reason: e.reason, at: e.at.toISOString() })),
      };
    });
  }

  /**
   * US-107 / FR-237, FR-238, AC-23.1: each account's latest balance from every connection this space has
   * had — ended ones too, whose figures only grow older — with its age and its label.
   */
  async balances(userId: string, spaceId: string): Promise<ProviderBalance[]> {
    await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const latest = (
      await this.db.execute(sql`
        select distinct on (f.connection_id, f.account_ref)
               f.connection_id, f.account_ref, f.payload, f.fetched_at, f.fresh_until,
               (select a.payload from connection_facts a
                 where a.connection_id = f.connection_id and a.scope = 'accounts' and a.account_ref = f.account_ref
                 order by a.fetched_at desc limit 1) as account
          from connection_facts f
         where f.space_id = ${spaceId} and f.scope = 'balances'
         order by f.connection_id, f.account_ref, f.fetched_at desc
      `)
    ).rows as { connection_id: string; account_ref: string; payload: Record<string, string>; fetched_at: string | Date; fresh_until: string | Date; account: Record<string, string> | null }[];
    if (latest.length === 0) return [];
    const views = new Map((await this.list(userId, spaceId)).map((c) => [c.id, c]));
    const now = this.clock.now();
    return latest
      .map((r) => {
        const c = views.get(r.connection_id)!;
        const fetchedAt = new Date(r.fetched_at);
        const freshUntil = new Date(r.fresh_until);
        return {
          connectionId: r.connection_id,
          provider: c.provider,
          connectionStatus: c.status,
          account: { ref: r.account_ref, name: r.account?.name ?? null, type: r.account?.type ?? null, last4: r.account?.last4 ?? null },
          amountMinor: String(r.payload.amountMinor),
          currency: String(r.payload.currency),
          asOf: String(r.payload.asOf),
          fetchedAt: fetchedAt.toISOString(),
          freshUntil: freshUntil.toISOString(),
          ...freshnessOf({ fetchedAt, freshUntil }, now),
        };
      })
      .sort((a, b) => a.provider.name.localeCompare(b.provider.name) || a.account.ref.localeCompare(b.account.ref));
  }

  // --- US-105: ending, suspending, agreeing again, and reading -----------------------------------

  /** FR-231, US-105: one action — the grant is gone in the same request, and nothing more is read. */
  async revoke(userId: string, spaceId: string, connectionId: string, reason: UserRevokeReason | null): Promise<ConnectionView> {
    await this.spaces.requirePermission(userId, spaceId, 'space.connections');
    const c = await this.inSpace(spaceId, connectionId);
    await this.end(c, 'user', userId, reason);
    return (await this.list(userId, spaceId)).find((x) => x.id === connectionId)!;
  }

  /** FR-236: the provider, or the platform on a security ground, ends it — with the reason, shown to the space. */
  async revokeAs(actor: Exclude<ConnectionActor, 'user'>, connectionId: string, reason: string): Promise<void> {
    const [c] = await this.db.select().from(connections).where(eq(connections.id, connectionId));
    if (!c) throw new AppError(HttpStatus.NOT_FOUND, 'connection_not_found', 'No such connection.');
    await this.end(c, actor, null, reason);
  }

  /** AC-22.2: the notice as it reads now, for the same scopes and the same end date. */
  async reconsentNotice(userId: string, spaceId: string, connectionId: string): Promise<ConsentNotice> {
    await this.spaces.requirePermission(userId, spaceId, 'space.connections');
    const c = await this.reconsentable(spaceId, connectionId);
    return this.notice(userId, spaceId, { provider: c.provider, scopes: c.scopes, months: c.months as ConnectionMonths, expiresAt: c.expiresAt });
  }

  /** FR-232: agreeing to the changed notice starts reading again — with a fresh grant. */
  async reconsent(userId: string, spaceId: string, connectionId: string, noticeVersion: string): Promise<ConnectionView> {
    const notice = await this.reconsentNotice(userId, spaceId, connectionId);
    if (noticeVersion !== notice.version) {
      throw new AppError(HttpStatus.CONFLICT, 'notice_changed', 'The notice changed since it was shown: read it again before agreeing.', { noticeVersion: notice.version });
    }
    const now = this.clock.now();
    const grant = await this.providers.authorize(notice.provider.key, { scopes: notice.scopes, expiresAt: new Date(notice.expiresAt) });
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(connections)
        .set({ status: 'active', noticeVersion: notice.version })
        .where(and(eq(connections.id, connectionId), ne(connections.status, 'revoked')))
        .returning({ id: connections.id });
      if (!row) throw new AppError(HttpStatus.CONFLICT, 'connection_revoked', 'This connection was ended.');
      await tx.delete(connectionCredentials).where(eq(connectionCredentials.connectionId, connectionId));
      await tx.insert(connectionCredentials).values({ connectionId, grant, createdAt: now });
      await tx.insert(connectionEvents).values({ spaceId, connectionId, kind: 'reconsented', actor: 'user', actorUserId: userId, noticeVersion: notice.version, at: now });
    });
    return (await this.list(userId, spaceId)).find((x) => x.id === connectionId)!;
  }

  /**
   * One read of one connection. AC-22.3: revoked, expired or awaiting consent, it fails at once — and
   * if it is ended while the provider is answering, what came back is dropped: no fact is written
   * unless the grant is still there, under a lock the revocation has to wait for.
   */
  async read(connectionId: string): Promise<{ facts: number }> {
    const [c] = await this.db.select().from(connections).where(eq(connections.id, connectionId));
    if (!c) throw new AppError(HttpStatus.NOT_FOUND, 'connection_not_found', 'No such connection.');
    const provider = await this.gate(c);
    const [cred] = await this.db.select().from(connectionCredentials).where(eq(connectionCredentials.connectionId, c.id));
    if (!cred) throw this.refusal('connection_revoked');
    const now = this.clock.now();
    // FR-249: from the last successful read, seven days back — never before the connection began. What was
    // already held comes back under the same reference and is not written twice.
    const since = c.syncedThrough ? new Date(Math.max(c.syncedThrough.getTime() - OVERLAP_DAYS * 86_400_000, c.consentedAt.getTime())) : now;
    // US-106: only the accounts whose holder this connection may read are asked for.
    const { facts: supplied, unavailable } = await this.providers.fetch(provider.key, { grant: cred.grant, scopes: c.scopes, holder: c.holder, asOf: now, since });
    try {
      const written = await this.write(c, cred.grant, supplied, now, unavailable);
      // E24 / FR-244: transactions on linked accounts become proposals — never entries.
      await this.feed.feed(c.id);
      return written;
    } catch (err) {
      // AC-22.4: the database refuses a fact about an account this connection may not reach — and with it, the whole read.
      const code = (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
      if (code === 'UF015') throw this.refusal('connection_separation');
      throw err;
    }
  }

  private write(c: Row, grant: string, supplied: SuppliedFact[], now: Date, unavailable: FetchResult['unavailable'] = []): Promise<{ facts: number }> {
    return this.db.transaction(async (tx) => {
      const held = await tx.execute(sql`select 1 from connection_credentials where connection_id = ${c.id} and "grant" = ${grant} for update`);
      const [still] = await tx.select({ status: connections.status }).from(connections).where(eq(connections.id, c.id));
      if (held.rows.length === 0 || still?.status !== 'active') throw this.refusal('connection_revoked');
      // Only the scopes consented to, whatever the provider sent.
      const facts = supplied.filter((f) => c.scopes.includes(f.scope)).map((f, _, all) => ({ ...f, fingerprint: f.scope === 'transactions' ? fingerprintOf(c.provider, f, all) : null }));
      // FR-252: each account's outcome in this read — an outage is the account's, not the connection's.
      const readRefs = [...new Set(facts.map((f) => f.accountRef))].filter((ref) => !unavailable.some((u) => u.accountRef === ref));
      const outcomes = [
        ...readRefs.map((accountRef) => ({ spaceId: c.spaceId, connectionId: c.id, accountRef, outcome: 'read' as const, reason: null, at: now })),
        ...unavailable.map((u) => ({ spaceId: c.spaceId, connectionId: c.id, accountRef: u.accountRef, outcome: 'unavailable' as const, reason: u.reason.slice(0, 200), at: now })),
      ];
      if (outcomes.length) await tx.insert(connectionAccountReads).values(outcomes);
      // FR-249: the cursor moves only on a read that was written.
      await tx.update(connections).set({ syncedThrough: now }).where(eq(connections.id, c.id));
      if (facts.length === 0) return { facts: 0 };
      // FR-243: the same transaction under another reference repeats one already held — kept, and linked to it.
      const prints = facts.map((f) => f.fingerprint).filter((x): x is string => x !== null);
      const originals = prints.length
        ? await tx
            .select({ id: connectionFacts.id, fingerprint: connectionFacts.fingerprint, connectionId: connectionFacts.connectionId, ref: connectionFacts.providerRef })
            .from(connectionFacts)
            .where(and(eq(connectionFacts.spaceId, c.spaceId), inArray(connectionFacts.fingerprint, prints), isNull(connectionFacts.duplicateOf)))
        : [];
      const written = await tx
        .insert(connectionFacts)
        .values(
          facts.map((f) => {
            const original = f.fingerprint ? originals.find((o) => o.fingerprint === f.fingerprint && !(o.connectionId === c.id && o.ref === f.ref)) : undefined;
            return {
              spaceId: c.spaceId,
              connectionId: c.id,
              provider: c.provider,
              scope: f.scope,
              providerRef: f.ref,
              accountRef: f.accountRef,
              holder: f.holder,
              payload: f.payload,
              fetchedAt: now,
              freshUntil: new Date(now.getTime() + FRESHNESS_HOURS[f.scope] * 3_600_000),
              fingerprint: f.fingerprint,
              duplicateOf: original?.id ?? null,
            };
          }),
        )
        .onConflictDoNothing()
        .returning({ id: connectionFacts.id });
      return { facts: written.length };
    });
  }

  /** The daily run: every live connection read once; those that may not be read are counted, not read. */
  async sync(): Promise<{ read: number; facts: number; refused: number }> {
    const live = await this.db.select({ id: connections.id }).from(connections).where(eq(connections.status, 'active'));
    let read = 0;
    let facts = 0;
    let refused = 0;
    for (const { id } of live) {
      try {
        facts += (await this.read(id)).facts;
        read++;
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        refused++;
      }
    }
    return { read, facts, refused };
  }

  // ---------------------------------------------------------------------------------------------

  /** Whether this connection may be read now; on a changed notice it is suspended, with the event saying why (FR-232). */
  private async gate(c: Row): Promise<ProviderInfo> {
    if (c.status === 'revoked') throw this.refusal('connection_revoked');
    if (c.expiresAt <= this.clock.now()) throw this.refusal('connection_expired');
    if (c.status === 'suspended') throw this.refusal('reconsent_required');
    const provider = this.providers.list().find((p) => p.key === c.provider);
    if (!provider) throw this.refusal('reconsent_required');
    const current = this.versionFor(provider);
    if (c.noticeVersion !== current) {
      const termsChanged = !c.noticeVersion.endsWith(`/${provider.key}@${provider.termsVersion}`);
      const now = this.clock.now();
      await this.db.transaction(async (tx) => {
        const [row] = await tx.update(connections).set({ status: 'suspended' }).where(and(eq(connections.id, c.id), eq(connections.status, 'active'))).returning({ id: connections.id });
        if (row) {
          await tx.insert(connectionEvents).values({
            spaceId: c.spaceId,
            connectionId: c.id,
            kind: 'suspended',
            actor: termsChanged ? 'provider' : 'platform',
            noticeVersion: c.noticeVersion,
            reason: termsChanged ? 'terms_changed' : 'notice_changed',
            at: now,
          });
        }
      });
      throw this.refusal('reconsent_required');
    }
    return provider;
  }

  /** Ends a connection once: grant deleted, status and date set, the event recorded — all together. */
  private async end(c: Row, actor: ConnectionActor, userId: string | null, reason: string | null): Promise<void> {
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      await tx.delete(connectionCredentials).where(eq(connectionCredentials.connectionId, c.id));
      const [row] = await tx
        .update(connections)
        .set({ status: 'revoked', revokedAt: now })
        .where(and(eq(connections.id, c.id), ne(connections.status, 'revoked')))
        .returning({ id: connections.id });
      // Already ended: nothing more to record.
      if (!row) return;
      await tx.insert(connectionEvents).values({ spaceId: c.spaceId, connectionId: c.id, kind: 'revoked', actor, actorUserId: userId, noticeVersion: c.noticeVersion, reason, at: now });
    });
  }

  private async inSpace(spaceId: string, connectionId: string): Promise<Row> {
    const [c] = await this.db.select().from(connections).where(and(eq(connections.id, connectionId), eq(connections.spaceId, spaceId)));
    if (!c) throw new AppError(HttpStatus.NOT_FOUND, 'connection_not_found', 'No such connection.');
    return c;
  }

  private async reconsentable(spaceId: string, connectionId: string): Promise<Row> {
    const c = await this.inSpace(spaceId, connectionId);
    if (c.status === 'revoked') throw this.refusal('connection_revoked');
    if (c.expiresAt <= this.clock.now()) throw this.refusal('connection_expired');
    return c;
  }

  private refusal(code: 'connection_revoked' | 'connection_expired' | 'reconsent_required' | 'connection_separation'): AppError {
    const words = {
      connection_revoked: 'This connection was ended.',
      connection_expired: 'This connection reached its end date.',
      reconsent_required: 'The notice changed: nothing is read until it is agreed to again.',
      connection_separation: 'The provider sent an account this connection may not reach; nothing was written.',
    };
    return new AppError(HttpStatus.CONFLICT, code, words[code]);
  }

  private provider(key: string): ProviderInfo {
    const provider = this.providers.list().find((p) => p.key === key);
    if (!provider) throw new AppError(HttpStatus.NOT_FOUND, 'provider_not_found', 'No such provider.');
    return provider;
  }

  /** Only what the provider offers, each once, in a fixed order — so the same request reads the same. */
  private scopesOf(provider: ProviderInfo, asked: ConnectionScope[]): ConnectionScope[] {
    if (asked.length === 0) throw new AppError(HttpStatus.BAD_REQUEST, 'scopes_required', 'Name what the connection may read.');
    const refused = asked.filter((s) => !provider.scopes.includes(s));
    if (refused.length) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'scope_not_offered', 'This provider does not offer that.', { scopes: refused });
    return CONNECTION_SCOPES.filter((s) => asked.includes(s));
  }

  /** UFE's wording and the provider's terms together: a change in either is a new notice. */
  private versionFor(provider: ProviderInfo): string {
    return `${CONSENT_NOTICE_VERSION}/${provider.key}@${provider.termsVersion}`;
  }

  private expiryFrom(from: Date, months: number): Date {
    const d = new Date(from);
    d.setUTCMonth(d.getUTCMonth() + months);
    return d;
  }
}
