/**
 * US-027: the daily run that tells people what is coming due. The worker only keeps the schedule;
 * the API owns the data, works out who has what due, and queues the emails this worker sends.
 */
export const REMINDER_JOB = 'due-reminders';

export interface ReminderRunResult {
  emails: number;
  items: number;
}

/** Asks the API to send today's reminders. Throws on any failure so BullMQ retries the run. */
export async function runReminders(apiUrl: string, token: string, fetchFn: typeof fetch = fetch): Promise<ReminderRunResult> {
  const res = await fetchFn(new URL('/v1/internal/reminders/run', apiUrl), {
    method: 'POST',
    headers: { 'x-internal-token': token },
  });
  if (!res.ok) throw new Error(`reminder run failed: HTTP ${res.status}`);
  return (await res.json()) as ReminderRunResult;
}

export interface DeletionRunResult {
  completed: number;
  blocked: number;
  expired: number;
}

/**
 * US-068 / AC-12.4: on the same daily schedule, carry out the account deletions whose delay has passed,
 * and remove what was kept once its retention period ends. The API does the work; this only asks.
 */
export async function runDeletions(apiUrl: string, token: string, fetchFn: typeof fetch = fetch): Promise<DeletionRunResult> {
  const res = await fetchFn(new URL('/v1/internal/deletions/run', apiUrl), {
    method: 'POST',
    headers: { 'x-internal-token': token },
  });
  if (!res.ok) throw new Error(`deletion run failed: HTTP ${res.status}`);
  return (await res.json()) as DeletionRunResult;
}

export interface ConnectionSyncResult {
  read: number;
  facts: number;
  refused: number;
}

/**
 * E22 / US-105: once a day, read what each live connection consented to. The API refuses any
 * connection that is revoked, expired, or waiting for consent again; this only asks.
 */
export async function runConnectionSync(apiUrl: string, token: string, fetchFn: typeof fetch = fetch): Promise<ConnectionSyncResult> {
  const res = await fetchFn(new URL('/v1/internal/connections/sync', apiUrl), {
    method: 'POST',
    headers: { 'x-internal-token': token },
  });
  if (!res.ok) throw new Error(`connection sync failed: HTTP ${res.status}`);
  return (await res.json()) as ConnectionSyncResult;
}

export interface EcfResendResult {
  resent: number;
  answered: number;
  waiting: number;
}

/**
 * E19 / US-095: every e-CF issued in contingency is sent again, under the key it was first given. The API
 * decides; documents the authority still cannot take stay contingent for the next run.
 */
export async function runEcfResend(apiUrl: string, token: string, fetchFn: typeof fetch = fetch): Promise<EcfResendResult> {
  const res = await fetchFn(new URL('/v1/internal/ecf/resend', apiUrl), {
    method: 'POST',
    headers: { 'x-internal-token': token },
  });
  if (!res.ok) throw new Error(`e-CF resend failed: HTTP ${res.status}`);
  return (await res.json()) as EcfResendResult;
}
