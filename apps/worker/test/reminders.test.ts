import { describe, expect, it } from 'vitest';
import { runConnectionSync, runDeletions, runEcfResend, runReminders } from '../src/reminders';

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

describe('the daily deletion run (US-068)', () => {
  it('asks the API with the internal token, and fails loudly on a refusal', async () => {
    const calls: { url: string; token: string | null }[] = [];
    const ok = (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), token: new Headers(init.headers).get('x-internal-token') });
      return new Response(JSON.stringify({ completed: 1, blocked: 0, expired: 2 }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await runDeletions('http://api:4000', 'secret-token-123456', ok)).toEqual({ completed: 1, blocked: 0, expired: 2 });
    expect(calls).toEqual([{ url: 'http://api:4000/v1/internal/deletions/run', token: 'secret-token-123456' }]);
    const refused = (async () => new Response('no', { status: 401 })) as unknown as typeof fetch;
    await expect(runDeletions('http://api:4000', 'x', refused)).rejects.toThrow('deletion run failed: HTTP 401');
  });
});

describe('the daily connection sync (US-105)', () => {
  it('asks the API with the internal token, and fails loudly on a refusal', async () => {
    const calls: string[] = [];
    const ok = (async (url: URL, init: RequestInit) => {
      calls.push(`${String(url)} ${new Headers(init.headers).get('x-internal-token')}`);
      return new Response(JSON.stringify({ read: 2, facts: 7, refused: 1 }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await runConnectionSync('http://api:4000', 'secret-token-123456', ok)).toEqual({ read: 2, facts: 7, refused: 1 });
    expect(calls).toEqual(['http://api:4000/v1/internal/connections/sync secret-token-123456']);
    const refused = (async () => new Response('no', { status: 401 })) as unknown as typeof fetch;
    await expect(runConnectionSync('http://api:4000', 'x', refused)).rejects.toThrow('connection sync failed: HTTP 401');
  });
});

describe('the e-CF contingency resend (US-095)', () => {
  it('asks the API with the internal token, and fails loudly when refused', async () => {
    const calls: string[] = [];
    const ok = (async (url: URL, init: RequestInit) => {
      calls.push(`${url.toString()} ${(init.headers as Record<string, string>)['x-internal-token']}`);
      return new Response(JSON.stringify({ resent: 2, answered: 1, waiting: 1 }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await runEcfResend('http://api:4000', 'secret-token-123456', ok)).toEqual({ resent: 2, answered: 1, waiting: 1 });
    expect(calls).toEqual(['http://api:4000/v1/internal/ecf/resend secret-token-123456']);
    const refused = (async () => new Response('no', { status: 401 })) as unknown as typeof fetch;
    await expect(runEcfResend('http://api:4000', 'x', refused)).rejects.toThrow('e-CF resend failed: HTTP 401');
  });
});
