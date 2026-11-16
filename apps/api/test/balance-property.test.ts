import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { journalEntries } from '../src/db/schema';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

/** A small seeded generator, so a failure always reproduces with the same entries. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string, key?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: {
      ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}),
      ...(key ? { 'idempotency-key': key } : {}),
    },
  });
}

async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email');
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

type Line = { accountId: string; direction: 'debit' | 'credit'; amountMinor: string };

/**
 * Builds an entry of 2–6 lines. Balanced ones split one total across each side with whole minor
 * units; unbalanced ones are a balanced entry with one line nudged by 1–999 minor units.
 */
function randomEntry(next: () => number, accountIds: string[], balanced: boolean): Line[] {
  const pick = () => accountIds[Math.floor(next() * accountIds.length)]!;
  const total = 1n + BigInt(Math.floor(next() * 50_000_000));
  const split = (n: number): bigint[] => {
    const parts: bigint[] = [];
    let left = total;
    for (let i = 0; i < n - 1; i++) {
      const part = 1n + (left - BigInt(n - i)) * BigInt(Math.floor(next() * 1000)) / 1000n;
      parts.push(part);
      left -= part;
    }
    parts.push(left);
    return parts;
  };
  const debitCount = 1 + Math.floor(next() * 3);
  const creditCount = 1 + Math.floor(next() * 3);
  const lines: Line[] = [
    ...split(debitCount).map((a) => ({ accountId: pick(), direction: 'debit' as const, amountMinor: a.toString() })),
    ...split(creditCount).map((a) => ({ accountId: pick(), direction: 'credit' as const, amountMinor: a.toString() })),
  ];
  if (!balanced) {
    const i = Math.floor(next() * lines.length);
    const nudged = BigInt(lines[i]!.amountMinor) + 1n + BigInt(Math.floor(next() * 999));
    lines[i] = { ...lines[i]!, amountMinor: nudged.toString() };
  }
  return lines;
}

describe('US-010 / INV-01 property: an unbalanced entry never lands', () => {
  it('across 40 random entries, exactly the balanced ones are written and the books still balance', async () => {
    const cookie = await signedIn('maria@example.com');
    const space = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
    const accounts = (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie))
      .json()
      .accounts.filter((a: { isGroup: boolean }) => !a.isGroup)
      .map((a: { id: string }) => a.id);
    const next = rng(20261101);

    let accepted = 0;
    for (let i = 0; i < 40; i++) {
      const balanced = i % 2 === 0;
      const lines = randomEntry(next, accounts, balanced);
      const res = await request(
        'POST',
        `/v1/spaces/${space}/entries`,
        { date: '2026-11-01', description: `Caso ${i}`, lines },
        cookie,
        `property-${i}-0000`,
      );
      if (balanced) {
        expect(res.statusCode, `case ${i}: ${res.body}`).toBe(201);
        accepted++;
      } else {
        expect(res.statusCode, `case ${i}`).toBe(400);
        expect(res.json().error.code).toBe('entry_unbalanced');
      }
    }

    expect(await t.db.select().from(journalEntries)).toHaveLength(accepted);

    // Every stored entry balances on its own...
    const { rows: off } = await t.pg.query(
      `select entry_id from journal_lines group by entry_id
        having sum(case when direction = 'debit' then amount_minor else -amount_minor end) <> 0`,
    );
    expect(off).toEqual([]);

    // ...so the whole book balances: what you have and spent equals what you owe, own and earned.
    const list: { type: string; balanceMinor: string; isGroup: boolean }[] = (
      await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)
    ).json().accounts;
    const sum = (types: string[]) =>
      list.filter((a) => !a.isGroup && types.includes(a.type)).reduce((s, a) => s + BigInt(a.balanceMinor), 0n);
    expect(sum(['asset', 'expense'])).toBe(sum(['liability', 'equity', 'income']));
  });

  it('the refusal says by how much it is off', async () => {
    const cookie = await signedIn('maria@example.com');
    const space = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
    const accounts = (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts;
    const id = (key: string) => accounts.find((a: { templateKey: string }) => a.templateKey === key).id;

    const res = await request(
      'POST',
      `/v1/spaces/${space}/entries`,
      {
        date: '2026-11-01',
        description: 'Tres líneas descuadradas',
        lines: [
          { accountId: id('food'), direction: 'debit', amountMinor: '100000' },
          { accountId: id('transport'), direction: 'debit', amountMinor: '25000' },
          { accountId: id('cash'), direction: 'credit', amountMinor: '120000' },
        ],
      },
      cookie,
      'three-lines-0001',
    );

    expect(res.statusCode).toBe(400);
    expect(res.json().error.details).toEqual({ debitsMinor: '125000', creditsMinor: '120000' });
    expect(await t.db.execute(sql`select 1 from journal_entries`).then((r) => r.rows)).toHaveLength(0);
  });
});
