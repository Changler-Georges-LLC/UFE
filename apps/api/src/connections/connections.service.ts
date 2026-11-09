import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CONNECTION_SCOPES, type ConnectionMonths, type ConnectionScope, type ConnectionStatus, CONSENT_NOTICE_VERSION } from '@ufe/shared';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { can } from '../authz/permissions';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { connectionCredentials, connectionEvents, connections, memberships, type Role, users } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import { ConnectionProviders, type ProviderInfo } from './connection-provider';

export interface ConsentNotice {
  /** FR-228: the version recorded with the consent; a connection is refused if it is not the one shown. */
  version: string;
  /** Who asks: UFE, for this space, reading from this provider. */
  provider: { key: string; name: string; testMode: boolean };
  space: { id: string; kind: string; name: string | null };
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
  provider: { key: string; name: string; testMode: boolean };
  scopes: ConnectionScope[];
  status: ConnectionStatus;
  noticeVersion: string;
  consentedBy: string;
  consentedAt: string;
  months: number;
  expiresAt: string;
  events: { kind: string; actor: string; actorEmail: string | null; noticeVersion: string; reason: string | null; at: string }[];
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
  ) {}

  available(): readonly ProviderInfo[] {
    return this.providers.list();
  }

  /** FR-229: everything the consent screen states, from the request itself. */
  async notice(userId: string, spaceId: string, input: { provider: string; scopes: ConnectionScope[]; months: ConnectionMonths }): Promise<ConsentNotice> {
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
      provider: { key: provider.key, name: provider.name, testMode: provider.testMode },
      space: { id: space.id, kind: space.kind, name: space.name },
      scopes,
      frequency: provider.frequency,
      months: input.months,
      expiresAt: this.expiryFrom(this.clock.now(), input.months).toISOString(),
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
        .values({ spaceId, provider: notice.provider.key, scopes: notice.scopes, status: 'active', noticeVersion: notice.version, consentedBy: userId, consentedAt: now, months: notice.months, expiresAt, createdAt: now })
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
    const now = this.clock.now();
    return rows.map(({ c, by }) => {
      const provider = this.providers.list().find((p) => p.key === c.provider);
      return {
        id: c.id,
        provider: { key: c.provider, name: provider?.name ?? c.provider, testMode: provider?.testMode ?? false },
        scopes: c.scopes,
        status: c.status === 'active' && c.expiresAt <= now ? 'expired' : c.status,
        noticeVersion: c.noticeVersion,
        consentedBy: by,
        consentedAt: c.consentedAt.toISOString(),
        months: c.months,
        expiresAt: c.expiresAt.toISOString(),
        events: events
          .filter(({ e }) => e.connectionId === c.id)
          .map(({ e, email }) => ({ kind: e.kind, actor: e.actor, actorEmail: email, noticeVersion: e.noticeVersion, reason: e.reason, at: e.at.toISOString() })),
      };
    });
  }

  // ---------------------------------------------------------------------------------------------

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
