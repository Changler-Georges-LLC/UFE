import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { AppError } from '../common/errors';
import type { Database } from './database';
import { DB } from './token';
import { accessAudit, memberships } from './schema';

/**
 * US-033 / AC-07.8: when a request names an account or entry it cannot read, the answer is the same
 * "not found" as for one that does not exist — nothing is revealed — but if it does exist, private to
 * someone else, the refusal is recorded: who, where, what, and what they tried.
 */
@Injectable()
export class Privacy {
  private readonly logger = new Logger('Privacy');

  constructor(@Inject(DB) private readonly db: Database) {}

  async accountNotFound(userId: string, spaceId: string, accountId: string, action: string, status = HttpStatus.NOT_FOUND): Promise<never> {
    await this.auditIfHidden(userId, spaceId, 'account', accountId, action, sql`select ufe_hidden_account(${accountId}::uuid, ${spaceId}::uuid) as hidden`);
    await this.auditIfPrivateElsewhere(userId, spaceId, accountId, action);
    throw new AppError(status, 'account_not_found', status === HttpStatus.NOT_FOUND ? 'No account with this id in the space.' : 'Unknown account for this space.', {
      accountId,
    });
  }

  async entryNotFound(userId: string, spaceId: string, entryId: string, action: string): Promise<never> {
    await this.auditIfHidden(userId, spaceId, 'entry', entryId, action, sql`select ufe_hidden_entry(${entryId}::uuid, ${spaceId}::uuid) as hidden`);
    throw new AppError(HttpStatus.NOT_FOUND, 'entry_not_found', 'No entry with this id in the space.');
  }

  private async auditIfHidden(userId: string, spaceId: string, targetKind: 'account' | 'entry', targetId: string, action: string, check: ReturnType<typeof sql>) {
    const result = (await this.db.execute(check)) as unknown as { rows: { hidden: boolean }[] };
    if (!result.rows[0]?.hidden) return;
    this.logger.warn(`refused ${action} of private ${targetKind}=${targetId} user=${userId} space=${spaceId}`);
    await this.db.insert(accessAudit).values({ userId, spaceId, targetKind, targetId, action });
  }

  /**
   * E31 / FR-310 / AC-31.4: an account private to another space — a personal account, a household
   * member's money — named from a space the asker does belong to (a professional asking for the owner's
   * personal account from inside the business). Refused as "not found", and written to the access log of
   * the space the account belongs to, so its owner sees the attempt.
   */
  private async auditIfPrivateElsewhere(userId: string, spaceId: string, accountId: string, action: string) {
    const result = (await this.db.execute(sql`select ufe_private_account_space(${accountId}::uuid) as space`)) as unknown as { rows: { space: string | null }[] };
    const home = result.rows[0]?.space;
    if (!home || home === spaceId) return;
    const [member] = await this.db
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.spaceId, home), eq(memberships.userId, userId), eq(memberships.status, 'active')));
    if (member) return;
    this.logger.warn(`refused ${action} of private account=${accountId} in space=${home} from space=${spaceId} user=${userId}`);
    await this.db.insert(accessAudit).values({ userId, spaceId: home, targetKind: 'account', targetId: accountId, action });
  }
}
