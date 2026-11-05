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
