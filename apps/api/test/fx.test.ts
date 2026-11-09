import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { accounts, journalEntries, journalLines } from '../src/db/schema';
import { convertMinor, parseRate } from '@ufe/shared';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `fx-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown, cookie?: string, key?: string) {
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
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}


type Acc = { id: string; templateKey: string | null; balanceMinor: string; currency: string; foreignBalanceMinor: string | null };
type Row = { period: string; policyVersion: number; amountMinor: string; accumulatedMinor: string; netBookValueMinor: string; posted: boolean; entryId: string | null };

async function business(email = 'rosa@example.com') {
  const cookie = await signedIn(email);
  const id: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Taller Rosa' }, cookie)).json().space.id;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries((await list()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const call = (method: 'GET' | 'POST', path: string, body?: unknown, key?: string) => request(method, `/v1/spaces/${id}/${path}`, body, cookie, key);
  const ok = async (method: 'GET' | 'POST', path: string, body?: unknown, key?: string) => {
    const res = await call(method, path, body, key);
    if (res.statusCode >= 300) throw new Error(`${path}: ${res.body}`);
    return res.json();
  };
  /** Debit less credit on an account, from the journal itself. */
  const net = async (key: string) => {
    const rows = await t.db.select().from(journalLines).where(eq(journalLines.accountId, ids[key]!));
    return rows.reduce((s, l) => s + (l.direction === 'debit' ? l.amountMinor : -l.amountMinor), 0n);
  };
  /** Every entry and line of the space, byte for byte, hashed — AC-27.2 / AC-27.4. */
  const ledgerHash = async (exclude: string[] = []) => {
    const entries = await t.db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.spaceId, id), ...(exclude.length ? [sql`${journalEntries.id} not in (${sql.join(exclude.map((x) => sql`${x}`), sql`, `)})`] : [])))
      .orderBy(asc(journalEntries.createdAt), asc(journalEntries.id));
    const lines = entries.length
      ? await t.db
          .select()
          .from(journalLines)
          .where(inArray(journalLines.entryId, entries.map((e) => e.id)))
          .orderBy(asc(journalLines.entryId), asc(journalLines.lineNo))
      : [];
    const text = JSON.stringify([entries, lines], (_, v) => (typeof v === 'bigint' ? v.toString() : v));
    return createHash('sha256').update(text).digest('hex');
  };
  return { cookie, id, ids, call, ok, net, ledgerHash, list };
}


type Fx = {
  policy: { version: number; accountIds: string[]; rateSource: string; postingAccountId: string } | null;
  balances: { accountId: string; currency: string; foreignMinor: string; bookMinor: string }[];
  revaluations: { id: string; month: string; currency: string; rate: string; rateSource: string; policyVersion: number; entryId: string | null; netMinor: string; lines: { accountId: string; adjustmentMinor: string; bookAfterMinor: string }[] }[];
};

/** A business with a dollar account opened in July at 58.50, and a deposit in September at 59.20. */
async function exporter(email = 'exporta@example.com') {
  const b = await business(email);
  const usd = await b.call('POST', 'accounts', { kind: 'bank', name: 'Cuenta en dólares', currency: 'USD', openingBalanceMinor: '100000', openingDate: '2026-07-01', openingRate: '58.50', openingRateSource: 'Banco Central, tasa de venta' }, freshKey());
  if (usd.statusCode !== 201) throw new Error(usd.body);
  const usdId: string = usd.json().account.id;
  await b.ok(
    'POST',
    'entries',
    {
      date: '2026-09-15',
      description: 'Cobro de exportación',
      fx: { currency: 'USD', rate: '59.20', rateSource: 'Banco Central, tasa de compra' },
      lines: [
        { accountId: usdId, direction: 'debit', amountMinor: '2960000', foreignAmountMinor: '50000' },
        { accountId: b.ids.sales, direction: 'credit', amountMinor: '2960000' },
      ],
    },
    freshKey(),
  );
  return { ...b, usdId };
}

// The test clock reads 2026-11-14.
describe('FR-024 accounts and entries in another currency', () => {
  it('rates are exact decimals and conversion rounds half away from zero to the centavo', () => {
    expect(parseRate('58.50')).toBe(58500000n);
    expect(parseRate('0')).toBeNull();
    expect(parseRate('1.1234567')).toBeNull();
    expect(convertMinor(100000n, '58.50')).toBe(5850000n);
    expect(convertMinor(1n, '58.505')).toBe(59n);
    expect(convertMinor(-1n, '58.505')).toBe(-59n);
  });

  it('AC-02.8: a dollar account keeps its dollars, the books its pesos, and each entry its currency, rate and source', async () => {
    const x = await exporter();
    const usd = (await b(x).accounts()).find((a) => a.id === x.usdId)!;
    // US$1,000 at 58.50 plus US$500 at 59.20.
    expect(usd).toMatchObject({ currency: 'USD', foreignBalanceMinor: '150000', balanceMinor: '8810000' });
    const [entry] = await t.db.select().from(journalEntries).where(and(eq(journalEntries.spaceId, x.id), eq(journalEntries.description, 'Cobro de exportación')));
    const view = (await x.ok('GET', `entries/${entry!.id}`)).entry;
    expect(view.fx).toEqual({ currency: 'USD', rate: '59.20', rateSource: 'Banco Central, tasa de compra' });
    expect(view.lines[0]).toMatchObject({ amountMinor: '2960000', foreignAmountMinor: '50000' });
    expect(view.lines[1].foreignAmountMinor).toBeUndefined();
  });

  it('refuses a foreign line without its rate, a peso amount that is not the dollars at the rate, and a foreign account outside a business', async () => {
    const x = await exporter();
    const post = (body: Record<string, unknown>) => x.call('POST', 'entries', { date: '2026-10-01', description: 'X', ...body }, freshKey());
    const lines = (extra: Record<string, unknown> = {}) => [
      { accountId: x.usdId, direction: 'debit', amountMinor: '600000', foreignAmountMinor: '10000', ...extra },
      { accountId: x.ids.sales, direction: 'credit', amountMinor: '600000' },
    ];
    expect((await post({ lines: lines() })).json().error.code).toBe('fx_rate_required');
    expect((await post({ lines: lines(), fx: { currency: 'USD', rate: '59.00', rateSource: 'BC' } })).json().error).toMatchObject({ code: 'fx_amount_mismatch', details: { expectedMinor: '590000' } });
    expect((await post({ lines: lines({ foreignAmountMinor: undefined }), fx: { currency: 'USD', rate: '60', rateSource: 'BC' } })).json().error.code).toBe('foreign_amount_required');
    // Every other path into a dollar account meets the database, which wants the dollars and the rate.
    const transfer = await x.call('POST', 'transfers', { fromAccountId: x.ids.bank, toAccountId: x.usdId, amountMinor: '100', date: '2026-10-01' }, freshKey());
    expect(transfer.json().error.code).toBe('foreign_amount_required');

    const personal = await signedIn('persona@example.com');
    const pid = (await request('GET', '/v1/spaces', undefined, personal)).json().spaces[0].id;
    const refused = await request('POST', `/v1/spaces/${pid}/accounts`, { kind: 'bank', name: 'USD', currency: 'USD' }, personal, freshKey());
    expect(refused.json().error.code).toBe('currency_not_supported');
  });

  it('a reversal undoes the dollars and the pesos at the rate it was made at', async () => {
    const x = await exporter();
    const [entry] = await t.db.select().from(journalEntries).where(and(eq(journalEntries.spaceId, x.id), eq(journalEntries.description, 'Cobro de exportación')));
    const { entry: reversal } = await x.ok('POST', `entries/${entry!.id}/reversal`, { reason: 'duplicate' }, freshKey());
    expect(reversal.fx).toMatchObject({ currency: 'USD', rate: '59.20' });
    expect((await b(x).accounts()).find((a) => a.id === x.usdId)).toMatchObject({ foreignBalanceMinor: '100000', balanceMinor: '5850000' });
  });
});

describe('US-120 foreign balances revalued at close', () => {
  it('FR-277, FR-278, AC-27.4: a policy names balances, source and account; revaluation is one new entry and the rest of the ledger hashes the same', async () => {
    const x = await exporter();
    expect((await x.call('POST', 'fx/revaluations', { month: '2026-10', rates: { USD: '60.00' } })).json().error.code).toBe('policy_required');
    const fx: Fx = await x.ok('POST', 'fx/policy', { accountIds: [x.usdId], rateSource: 'Banco Central, tasa de venta al cierre', postingAccountId: x.ids.fx_differences });
    expect(fx.policy).toMatchObject({ version: 1, accountIds: [x.usdId], rateSource: 'Banco Central, tasa de venta al cierre' });
    expect(fx.balances).toEqual([{ accountId: x.usdId, currency: 'USD', foreignMinor: '150000', bookMinor: '8810000' }]);

    const before = await x.ledgerHash();
    expect((await x.call('POST', 'fx/revaluations', { month: '2026-11', rates: { USD: '60.00' } })).json().error.code).toBe('month_not_over');
    expect((await x.call('POST', 'fx/revaluations', { month: '2026-10', rates: {} })).json().error).toMatchObject({ code: 'rate_missing', details: { currency: 'USD' } });
    const after: Fx = await x.ok('POST', 'fx/revaluations', { month: '2026-10', rates: { USD: '60.00' } });
    const rev = after.revaluations[0]!;
    // US$1,500 at 60.00 is RD$90,000; the books had RD$88,100: a gain of RD$1,900.
    expect(rev).toMatchObject({ month: '2026-10', currency: 'USD', rate: '60.00', rateSource: 'Banco Central, tasa de venta al cierre', policyVersion: 1, netMinor: '190000' });
    expect(rev.lines).toEqual([expect.objectContaining({ accountId: x.usdId, adjustmentMinor: '190000', bookAfterMinor: '9000000' })]);
    // AC-27.4: every entry that existed before hashes exactly as it did.
    expect(await x.ledgerHash([rev.entryId!])).toBe(before);
    expect((await b(x).accounts()).find((a) => a.id === x.usdId)).toMatchObject({ foreignBalanceMinor: '150000', balanceMinor: '9000000' });
    expect(await x.net('fx_differences')).toBe(-190000n);
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.id, rev.entryId!));
    expect(entry).toMatchObject({ entryDate: '2026-10-31', transactionCurrency: 'USD', fxRate: '60.00', source: 'system' });

    // Once per month, and in order.
    expect((await x.call('POST', 'fx/revaluations', { month: '2026-10', rates: { USD: '61.00' } })).json().error.code).toBe('already_revalued');
    expect((await x.call('POST', 'fx/revaluations', { month: '2026-09', rates: { USD: '59.00' } })).json().error.code).toBe('later_revaluation_exists');
    await expect(t.db.execute(sql`update fx_revaluations set rate = '1' where id = ${rev.id}`)).rejects.toThrow();
  });

  it('a fall in the rate is a loss, said as one', async () => {
    const x = await exporter();
    await x.ok('POST', 'fx/policy', { accountIds: [x.usdId], rateSource: 'Banco Central', postingAccountId: x.ids.fx_differences });
    const after: Fx = await x.ok('POST', 'fx/revaluations', { month: '2026-10', rates: { USD: '58.00' } });
    // US$1,500 at 58.00 is RD$87,000 against RD$88,100: a loss of RD$1,100.
    expect(after.revaluations[0]!.netMinor).toBe('-110000');
    expect(await x.net('fx_differences')).toBe(110000n);
  });

  it('AC-27.5: an attempt to revalue a non-monetary item is refused with a typed error — and the database refuses it too', async () => {
    const x = await exporter();
    for (const key of ['inventory', 'fixed_assets', 'prepaid_expenses', 'owner_capital', 'sales', 'rent']) {
      const res = await x.call('POST', 'fx/policy', { accountIds: [x.ids[key]], rateSource: 'Banco Central', postingAccountId: x.ids.fx_differences });
      expect(res.json().error, key).toMatchObject({ code: 'non_monetary_item', details: { accountId: x.ids[key] } });
    }
    // A monetary balance already in pesos has nothing to revalue — a different refusal.
    expect((await x.call('POST', 'fx/policy', { accountIds: [x.ids.bank], rateSource: 'Banco Central', postingAccountId: x.ids.fx_differences })).json().error.code).toBe('not_foreign_currency');
    expect((await x.call('POST', 'fx/policy', { accountIds: [x.usdId], rateSource: 'Banco Central', postingAccountId: x.ids.bank })).json().error.code).toBe('posting_account_invalid');
    const { policy } = await x.ok('POST', 'fx/policy', { accountIds: [x.usdId], rateSource: 'Banco Central', postingAccountId: x.ids.fx_differences });
    const [row] = (await t.db.execute(sql`select id from fx_policies where space_id = ${x.id} and version = ${policy.version}`)).rows as { id: string }[];
    const err = await t.db.execute(sql`insert into fx_policy_accounts (space_id, policy_id, account_id) values (${x.id}, ${row!.id}, ${x.ids.inventory})`).catch((e: { cause?: { code?: string } }) => e);
    expect((err as { cause?: { code?: string } }).cause?.code).toBe('UF020');
  });

  it('a restored copy brings back dollar balances, rates and revaluations, with the same books', async () => {
    const x = await exporter();
    await x.ok('POST', 'fx/policy', { accountIds: [x.usdId], rateSource: 'Banco Central', postingAccountId: x.ids.fx_differences });
    await x.ok('POST', 'fx/revaluations', { month: '2026-10', rates: { USD: '60.00' } });
    const original: Fx = await x.ok('GET', 'fx');
    const archive = (await request('POST', `/v1/spaces/${x.id}/export`, {}, x.cookie)).rawPayload;
    const res = await t.app.inject({ method: 'POST', url: '/v1/restore', payload: archive, headers: { cookie: `${SESSION_COOKIE}=${x.cookie}`, 'content-type': 'application/zip' } });
    expect(res.statusCode).toBe(201);
    const copy: Fx = (await request('GET', `/v1/spaces/${res.json().spaces[0].id}/fx`, undefined, x.cookie)).json();
    const strip = (v: unknown) => JSON.stringify(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'id').replace(/"createdAt":"[^"]*"/g, '');
    expect(strip(copy)).toBe(strip(original));
  });
});

const b = (x: { list: () => Promise<{ id: string; currency: string; foreignBalanceMinor: string | null; balanceMinor: string }[]> }) => ({ accounts: x.list });
