import { HttpStatus, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors';
import type { Database } from './database';

/** Raised at commit by `ufe_check_controls` (migration 0039). */
const CONTROL_DRIFT = 'UF012';
const CONTROLS_BLOCKED = 'UF013';

const logger = new Logger('Controls');

function pgError(err: unknown): { code?: string; detail?: string } | undefined {
  const e = err as { code?: string; detail?: string; cause?: { code?: string; detail?: string } } | undefined;
  return e?.code ? e : e?.cause;
}

/**
 * US-046 / FR-091, AC-08.6: a posting refused because a control account drifted raises an incident.
 * The posting has already rolled back, so the incident is written afterwards, on the same connection;
 * the database writes it only if the drift is still there.
 */
export async function controlRefusal(err: unknown, db: Database): Promise<AppError | null> {
  const e = pgError(err);
  if (e?.code === CONTROLS_BLOCKED) {
    return new AppError(HttpStatus.CONFLICT, 'controls_blocked', 'A control check failed; nothing posts until it is resolved.');
  }
  if (e?.code !== CONTROL_DRIFT || !e.detail) return null;
  const spaceId = e.detail;
  await db.execute(sql`select ufe_record_control_incidents(${spaceId}::uuid)`);
  const figures = (await db.execute(sql`select control, ledger_minor::text, open_items_minor::text from ufe_control_figures(${spaceId}::uuid)`)) as unknown as {
    rows: { control: string; ledger_minor: string; open_items_minor: string }[];
  };
  const controls = figures.rows.map((r) => ({ control: r.control, ledgerMinor: r.ledger_minor, openItemsMinor: r.open_items_minor }));
  logger.error(`Control drift in space ${spaceId}: ${JSON.stringify(controls)}`);
  return new AppError(HttpStatus.CONFLICT, 'control_mismatch', 'A control account no longer matches its open items; posting is blocked.', { controls });
}
