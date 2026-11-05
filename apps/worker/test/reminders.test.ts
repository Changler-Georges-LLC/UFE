import { describe, expect, it } from 'vitest';
import { runReminders } from '../src/reminders';

describe('the daily reminder run (US-027)', () => {
  it('asks the API with the internal token and returns what it sent', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: URL, init: RequestInit) => {
      calls.push({ url: url.toString(), init });
      return new Response(JSON.stringify({ emails: 2, items: 5 }), { status: 200 });
    }) as unknown as typeof fetch;
    const result = await runReminders('http://api:4000', 'secret-token-1234567', fake);
    expect(result).toEqual({ emails: 2, items: 5 });
    expect(calls[0]!.url).toBe('http://api:4000/v1/internal/reminders/run');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers).toEqual({ 'x-internal-token': 'secret-token-1234567' });
  });

  it('fails loudly when the API refuses, so the job is retried', async () => {
    const fake = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;
    await expect(runReminders('http://api:4000', 'secret-token-1234567', fake)).rejects.toThrow('HTTP 503');
  });
});
