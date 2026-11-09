import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { accounts, journalEntries, journalLines } from '../src/db/schema';
import { schedule } from '../src/fixed-assets/schedule';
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
const freshKey = () => `asset-test-${++keys}-0000`;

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


type Acc = { id: string; templateKey: string | null; balanceMinor: string };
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
  return { cookie, id, ids, call, ok, net, ledgerHash };
}

const VAN = { name: 'Camioneta de reparto', location: 'Almacén principal', acquiredOn: '2026-01-10', costMinor: '12000000', method: 'straight_line', usefulLifeMonths: 60, residualMinor: '1200000' };

// The test clock reads 2026-11-14.
describe('US-118 depreciation from a stated policy', () => {
  it('the schedule ends exactly at the residual, whatever the method, and never splits a centavo', () => {
    const base = { acquiredOn: '2026-01-10', disposedOn: null, postings: [], impairments: [] };
    const sl = schedule({ ...base, costMinor: 100000n, policies: [{ version: 1, effectiveFrom: '2026-01', method: 'straight_line', usefulLifeMonths: 3, residualMinor: 0n }] });
    expect(sl.map((r) => r.amountMinor)).toEqual([33333n, 33333n, 33334n]);
    const db = schedule({ ...base, costMinor: 1000000n, policies: [{ version: 1, effectiveFrom: '2026-01', method: 'declining_balance', usefulLifeMonths: 24, residualMinor: 100000n }] });
    expect(db.length).toBe(24);
    expect(db.reduce((s, r) => s + r.amountMinor, 0n)).toBe(900000n);
    expect(db[db.length - 1]!.netBookValueMinor).toBe(100000n);
    // Faster at first: the first month of declining balance is more than straight line's.
    expect(db[0]!.amountMinor).toBeGreaterThan(900000n / 24n);
  });

  it('FR-270, AC-27.1: an asset enters register and books; its schedule names its policy version and sums to accumulated depreciation', async () => {
    const b = await business();
    const { asset } = await b.ok('POST', 'fixed-assets', { ...VAN, fundingAccountId: b.ids.bank }, freshKey());
    expect(asset).toMatchObject({ name: 'Camioneta de reparto', location: 'Almacén principal', acquiredOn: '2026-01-10', costMinor: '12000000', netBookValueMinor: '12000000', nextPeriod: '2026-01' });
    expect(asset.policy).toMatchObject({ version: 1, effectiveFrom: '2026-01', method: 'straight_line', usefulLifeMonths: 60, residualMinor: '1200000', reason: null });
    expect(asset.schedule.policyVersion).toBe(1);
    expect(asset.schedule.rows).toHaveLength(60);
    expect(asset.schedule.rows.every((r: Row) => r.policyVersion === 1 && !r.posted)).toBe(true);
    expect(asset.schedule.totals).toEqual({ postedMinor: '0', plannedMinor: '10800000', scheduledMinor: '10800000' });
    expect(await b.net('fixed_assets')).toBe(12000000n);
    expect(await b.net('bank')).toBe(-12000000n);

    // Only months that have ended are posted.
    expect((await b.call('POST', 'fixed-assets/depreciation', { through: '2026-11' })).json().error.code).toBe('month_not_over');
    const { run } = await b.ok('POST', 'fixed-assets/depreciation', { through: '2026-10' });
    expect(run.posted).toHaveLength(10);
    expect(run.totalMinor).toBe('1800000');
    const again = (await b.ok('POST', 'fixed-assets/depreciation', { through: '2026-10' })).run;
    expect(again.posted).toHaveLength(0);

    const detail = (await b.ok('GET', `fixed-assets/${asset.id}`)).asset;
    const posted: Row[] = detail.schedule.rows.filter((r: Row) => r.posted);
    expect(posted.map((r) => r.period)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10']);
    // AC-27.1: the posted months sum to accumulated depreciation — in the schedule, the register and the ledger.
    const postedSum = posted.reduce((s, r) => s + BigInt(r.amountMinor), 0n);
    expect(postedSum.toString()).toBe(detail.accumulatedDepreciationMinor);
    expect(posted[posted.length - 1]!.accumulatedMinor).toBe(detail.accumulatedDepreciationMinor);
    expect(-(await b.net('accumulated_depreciation'))).toBe(postedSum);
    expect(await b.net('depreciation_expense')).toBe(postedSum);
    expect(detail).toMatchObject({ netBookValueMinor: '10200000', nextPeriod: '2026-11' });
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.id, posted[9]!.entryId!));
    expect(entry).toMatchObject({ entryDate: '2026-10-31', source: 'system' });
  });

  it('FR-272, AC-27.2: a change in useful life is prospective — every prior posting hashes the same before and after', async () => {
    const b = await business();
    const { asset } = await b.ok('POST', 'fixed-assets', { ...VAN, fundingAccountId: b.ids.bank }, freshKey());
    await b.ok('POST', 'fixed-assets/depreciation', { through: '2026-10' });
    const before = (await b.ok('GET', `fixed-assets/${asset.id}`)).asset.schedule.rows as Row[];
    const hash = await b.ledgerHash();

    // Life is counted from acquisition: ten months are already depreciated.
    const short = await b.call('POST', `fixed-assets/${asset.id}/policy`, { usefulLifeMonths: 10, reason: 'Se usa más de lo previsto' });
    expect(short.json().error).toMatchObject({ code: 'useful_life_too_short', details: { minimumMonths: 11 } });
    const { asset: changed } = await b.ok('POST', `fixed-assets/${asset.id}/policy`, { usefulLifeMonths: 36, reason: 'Se usa más de lo previsto' });

    expect(await b.ledgerHash()).toBe(hash);
    expect(changed.policies.map((p: { version: number; effectiveFrom: string }) => [p.version, p.effectiveFrom])).toEqual([
      [1, '2026-01'],
      [2, '2026-11'],
    ]);
    expect(changed.schedule.policyVersion).toBe(2);
    const after = changed.schedule.rows as Row[];
    expect(after.slice(0, 10)).toEqual(before.slice(0, 10));
    expect(after.slice(10).every((r) => r.policyVersion === 2)).toBe(true);
    // 36 months from January 2026: the last is December 2028, and it still ends exactly at the residual.
    expect(after).toHaveLength(36);
    expect(after[35]).toMatchObject({ period: '2028-12', netBookValueMinor: '1200000' });
    expect(changed.schedule.totals.scheduledMinor).toBe('10800000');

    // The record cannot be bent afterwards either.
    await expect(t.db.execute(sql`update depreciation_postings set amount_minor = 1 where asset_id = ${asset.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`update depreciation_policies set useful_life_months = 99 where asset_id = ${asset.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`update fixed_assets set cost_minor = 1 where id = ${asset.id}`)).rejects.toThrow();
  });

  it('FR-273, AC-27.3: a disposal above book value records a gain and shows the date; the asset leaves the books', async () => {
    const b = await business();
    const { asset } = await b.ok('POST', 'fixed-assets', { ...VAN, fundingAccountId: b.ids.bank }, freshKey());
    const body = { disposedOn: '2026-11-05', proceedsMinor: '11000000', proceedsAccountId: b.ids.bank };
    // The book value it is measured against must be the ledger's: the months before are posted first.
    expect((await b.call('POST', `fixed-assets/${asset.id}/disposal`, body)).json().error).toMatchObject({ code: 'depreciation_behind', details: { through: '2026-10' } });
    await b.ok('POST', 'fixed-assets/depreciation', { through: '2026-10' });
    const { asset: gone } = await b.ok('POST', `fixed-assets/${asset.id}/disposal`, body);
    // Book value 12,000,000 − 1,800,000 = 10,200,000; sold for 11,000,000: a gain of 800,000.
    expect(gone.disposal).toMatchObject({ disposedOn: '2026-11-05', proceedsMinor: '11000000', gainLossMinor: '800000' });
    expect(gone).toMatchObject({ netBookValueMinor: '0', nextPeriod: null });
    expect(await b.net('disposal_gain')).toBe(-800000n);
    expect(await b.net('fixed_assets')).toBe(0n);
    expect(await b.net('accumulated_depreciation')).toBe(0n);
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.id, gone.disposal.entryId));
    expect(entry!.entryDate).toBe('2026-11-05');

    // Once gone: no second disposal, no more depreciation, no new policy.
    expect((await b.call('POST', `fixed-assets/${asset.id}/disposal`, body)).json().error.code).toBe('asset_disposed');
    expect((await b.call('POST', `fixed-assets/${asset.id}/policy`, { usefulLifeMonths: 30, reason: 'Ya no importa' })).json().error.code).toBe('asset_disposed');
    expect((await b.ok('POST', 'fixed-assets/depreciation', { through: '2026-10' })).run.posted).toHaveLength(0);

    // Below book value, scrapped for nothing: a loss, said as one.
    const { asset: drill } = await b.ok('POST', 'fixed-assets', { ...VAN, fundingAccountId: b.ids.bank, name: 'Taladro', acquiredOn: '2026-10-01', costMinor: '600000', residualMinor: '0', usefulLifeMonths: 12 }, freshKey());
    await b.ok('POST', 'fixed-assets/depreciation', { through: '2026-10' });
    const scrapped = (await b.ok('POST', `fixed-assets/${drill.id}/disposal`, { disposedOn: '2026-11-02', proceedsMinor: '0' })).asset;
    expect(scrapped.disposal).toMatchObject({ proceedsMinor: '0', gainLossMinor: '-550000' });
    expect(await b.net('disposal_loss')).toBe(550000n);
  });

  it('FR-274: an impairment is a judgement in the owner’s words, labelled so; the months to come are reworked from it', async () => {
    const b = await business();
    const { asset } = await b.ok('POST', 'fixed-assets', { ...VAN, fundingAccountId: b.ids.bank }, freshKey());
    await b.ok('POST', 'fixed-assets/depreciation', { through: '2026-10' });
    expect((await b.call('POST', `fixed-assets/${asset.id}/impairments`, { impairedOn: '2026-11-03', amountMinor: '1000000', basis: 'Choque' }, freshKey())).statusCode).toBe(400);
    const too = await b.call('POST', `fixed-assets/${asset.id}/impairments`, { impairedOn: '2026-11-03', amountMinor: '99000000', basis: 'Un choque dañó la carrocería' }, freshKey());
    expect(too.json().error.code).toBe('impairment_above_book_value');
    const hash = await b.ledgerHash();
    const { asset: hurt } = await b.ok('POST', `fixed-assets/${asset.id}/impairments`, { impairedOn: '2026-11-03', amountMinor: '1000000', basis: 'Un choque dañó la carrocería' }, freshKey());
    expect(hurt.impairments).toEqual([expect.objectContaining({ amountMinor: '1000000', basis: 'Un choque dañó la carrocería', label: 'judgement' })]);
    expect(hurt).toMatchObject({ impairedMinor: '1000000', netBookValueMinor: '9200000', accumulatedDepreciationMinor: '1800000' });
    expect(await b.net('impairment_loss')).toBe(1000000n);
    // Nothing posted before it moved; the remaining months now spread the lower value to the same residual.
    expect(await b.ledgerHash([hurt.impairments[0].entryId])).toBe(hash);
    const rows = hurt.schedule.rows as Row[];
    expect(rows).toHaveLength(60);
    expect(rows[59]!.netBookValueMinor).toBe('1200000');
    expect(BigInt(hurt.schedule.totals.scheduledMinor) + 1000000n).toBe(10800000n);
  });

  it('fixed assets move only through the register; and the register is a business’s', async () => {
    const b = await business();
    const { asset } = await b.ok('POST', 'fixed-assets', { ...VAN, fundingAccountId: b.ids.bank }, freshKey());
    const manual = await b.call(
      'POST',
      'entries',
      {
        date: '2026-11-01',
        description: 'A mano',
        lines: [
          { accountId: b.ids.accumulated_depreciation, direction: 'debit', amountMinor: '100' },
          { accountId: b.ids.bank, direction: 'credit', amountMinor: '100' },
        ],
      },
      freshKey(),
    );
    expect(manual.json().error.code).toBe('control_account');
    const reversal = await b.call('POST', `entries/${asset.acquisitionEntryId}/reversal`, { reason: 'duplicate' }, freshKey());
    expect(reversal.json().error.code).toBe('control_account');
    // What pays for an asset cannot itself be a control account or an expense.
    for (const key of ['inventory', 'rent', 'owner_drawings']) {
      const res = await b.call('POST', 'fixed-assets', { ...VAN, fundingAccountId: b.ids[key] }, freshKey());
      expect(res.json().error.code).toBe('funding_account_invalid');
    }
    // Strict: an unknown field is refused, not ignored.
    expect((await b.call('POST', 'fixed-assets', { ...VAN, fundingAccountId: b.ids.bank, depreciateFaster: true }, freshKey())).statusCode).toBe(400);

    const personalCookie = await signedIn('ana@example.com');
    const personal = (await request('GET', '/v1/spaces', undefined, personalCookie)).json().spaces[0].id;
    expect([403, 409]).toContain((await request('GET', `/v1/spaces/${personal}/fixed-assets`, undefined, personalCookie)).statusCode);
    // Someone outside the business sees nothing of it.
    expect((await request('GET', `/v1/spaces/${b.id}/fixed-assets/${asset.id}`, undefined, personalCookie)).statusCode).toBeGreaterThanOrEqual(403);
    const accs = await t.db.select().from(accounts).where(and(eq(accounts.spaceId, b.id), inArray(accounts.templateKey, ['fixed_assets', 'accumulated_depreciation', 'depreciation_expense', 'impairment_loss', 'disposal_gain', 'disposal_loss'])));
    expect(accs).toHaveLength(6);
  });

  it('a restored copy brings back the register, its policy versions, its postings and its disposal, with the same books', async () => {
    const b = await business();
    const { asset } = await b.ok('POST', 'fixed-assets', { ...VAN, fundingAccountId: b.ids.bank }, freshKey());
    await b.ok('POST', 'fixed-assets/depreciation', { through: '2026-10' });
    await b.ok('POST', `fixed-assets/${asset.id}/policy`, { usefulLifeMonths: 36, reason: 'Se usa más de lo previsto' });
    await b.ok('POST', `fixed-assets/${asset.id}/disposal`, { disposedOn: '2026-11-05', proceedsMinor: '11000000', proceedsAccountId: b.ids.bank });
    const original = (await b.ok('GET', 'fixed-assets')).assets;

    const archive = (await request('POST', `/v1/spaces/${b.id}/export`, {}, b.cookie)).rawPayload;
    const res = await t.app.inject({ method: 'POST', url: '/v1/restore', payload: archive, headers: { cookie: `${SESSION_COOKIE}=${b.cookie}`, 'content-type': 'application/zip' } });
    expect(res.statusCode).toBe(201);
    const restored: string = res.json().spaces[0].id;
    const copy = (await request('GET', `/v1/spaces/${restored}/fixed-assets`, undefined, b.cookie)).json().assets;
    const strip = (xs: { id: string; disposal: { entryId: string } | null; policy: { createdAt: string } }[]) =>
      xs.map(({ id: _, disposal, policy, ...rest }) => ({ ...rest, disposal: disposal && { ...disposal, entryId: null }, policy: { ...policy, createdAt: null } }));
    expect(strip(copy)).toEqual(strip(original));
  });
});
