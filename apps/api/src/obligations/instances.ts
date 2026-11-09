import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import type { Database } from '../db/database';
import { Obligation, ObligationInstance, obligationInstances, obligations } from '../db/schema';
import { addDays, instanceDates } from '../income/schedule';

/** One dated instance of an obligation, as it stands today. */
export interface DueInstance {
  obligationId: string;
  kind: Obligation['kind'];
  payee: string;
  categoryAccountId: string;
  /** The scheduled date; it names the instance in URLs even when an amendment moves it. */
  scheduledOn: string;
  /** When it is due now: the amended date if it was moved. */
  dueOn: string;
  /** What it will cost: the amended amount if it was changed. */
  amountMinor: string;
  amended: boolean;
  /**
   * FR-050. `upcoming` is still ahead, `due` is due today, `lapsed` passed with nothing recorded; `paid`
   * and `skipped` are settled.
   */
  state: 'upcoming' | 'due' | 'lapsed' | 'paid' | 'skipped';
  /**
   * For a paid instance: posted through UFE (`ledger`), reported paid elsewhere (`user_reported`, AC-05.4),
   * or confirmed by a payment provider (`provider_verified`, US-116).
   */
  provenance: 'ledger' | 'user_reported' | 'provider_verified' | null;
  /** US-116: the provider's confirmation that paid it. */
  confirmationFactId: string | null;
  paidOn: string | null;
  spendId: string | null;
  /** US-024: for an instalment paid through UFE, the split repayment. */
  repaymentId: string | null;
  skipReason: string | null;
  note: string | null;
  settledAt: string | null;
}

/** An amendment can move a date by up to this much, so schedules are read with this much slack. */
const MOVE_SLACK_DAYS = 62;

/**
 * Every instance whose current due date falls between `from` and `to`, oldest first. Dates come from
 * each obligation's schedule; stored instance rows add what happened to them (FR-051).
 */
export async function instancesBetween(
  db: Pick<Database, 'select'>,
  spaceId: string,
  from: string,
  to: string,
  today: string,
  only?: string[],
): Promise<DueInstance[]> {
  const list = await db
    .select()
    .from(obligations)
    .where(only ? and(eq(obligations.spaceId, spaceId), inArray(obligations.id, only)) : eq(obligations.spaceId, spaceId));
  if (list.length === 0) return [];
  const lo = addDays(from, -MOVE_SLACK_DAYS);
  const hi = addDays(to, MOVE_SLACK_DAYS);
  const rows = await db
    .select()
    .from(obligationInstances)
    .where(
      and(
        inArray(
          obligationInstances.obligationId,
          list.map((o) => o.id),
        ),
        gte(obligationInstances.dueOn, lo),
        lte(obligationInstances.dueOn, hi),
      ),
    );
  const byKey = new Map(rows.map((r) => [`${r.obligationId}:${r.dueOn}`, r]));
  const out: DueInstance[] = [];
  for (const o of list) {
    for (const scheduledOn of instanceDates(o, lo, hi)) {
      const view = toView(o, scheduledOn, byKey.get(`${o.id}:${scheduledOn}`), today);
      if (view.dueOn >= from && view.dueOn <= to) out.push(view);
    }
  }
  return out.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.payee.localeCompare(b.payee));
}

export function toView(o: Obligation, scheduledOn: string, row: ObligationInstance | undefined, today: string): DueInstance {
  const dueOn = row?.amendedDueOn ?? scheduledOn;
  const state: DueInstance['state'] =
    row?.state === 'paid' ? 'paid' : row?.state === 'skipped' ? 'skipped' : dueOn < today ? 'lapsed' : dueOn === today ? 'due' : 'upcoming';
  return {
    obligationId: o.id,
    kind: o.kind,
    payee: o.payee,
    categoryAccountId: o.categoryAccountId,
    scheduledOn,
    dueOn,
    amountMinor: (row?.amendedAmountMinor ?? o.amountMinor).toString(),
    amended: Boolean(row && (row.amendedAmountMinor !== null || row.amendedDueOn !== null)),
    state,
    provenance: row?.provenance ?? null,
    confirmationFactId: row?.confirmationFactId ?? null,
    paidOn: row?.paidOn ?? null,
    spendId: row?.spendId ?? null,
    repaymentId: row?.repaymentId ?? null,
    skipReason: row?.skipReason ?? null,
    note: row?.note ?? null,
    settledAt: row?.settledAt?.toISOString() ?? null,
  };
}

/** Still owed: not paid, not skipped. */
export const isOpen = (i: DueInstance) => i.state === 'upcoming' || i.state === 'due' || i.state === 'lapsed';
