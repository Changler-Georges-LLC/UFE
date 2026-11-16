import { CADENCES } from '@ufe/shared';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const TOKEN = 'internal-test-token-0123456789';
const DAY = 86_400_000;

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `plans-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, cookie?: string, headers: Record<string, string> = {}) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...headers },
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

/** Signs in again after a clock jump, so the session's own lifetime does not get in the way. */
const again = async (email: string) => (await request('POST', '/v1/auth/session', { email, password: PASSWORD })).cookies.find((c) => c.name === SESSION_COOKIE)!.value;

async function business(email = 'dona@example.com') {
  const cookie = await signedIn(email);
  const id: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  const accounts = (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[];
  const ids = Object.fromEntries(accounts.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  return { cookie, id, ids, email };
}

const plan = async (cookie: string, spaceId: string) => (await request('GET', `/v1/spaces/${spaceId}/plan`, undefined, cookie)).json().plan;
const sale = (cookie: string, spaceId: string, cash: string, day = '2026-11-14') =>
  request('POST', `/v1/spaces/${spaceId}/sales`, { kind: 'cash', moneyAccountId: cash, soldOn: day, lines: [{ description: 'Arroz', quantity: '2', unitPriceMinor: '8000' }] }, cookie, { 'idempotency-key': freshKey() });

// The test clock reads 2026-11-14.
describe('US-074 prove it before paying', () => {
  it('FR-156: a new space starts a 14-day trial of its plan — no card, everything unlocked', async () => {
    const b = await business();
    expect(await plan(b.cookie, b.id)).toMatchObject({ plan: 'negocio', paidPlan: 'negocio', status: 'trial', trialEndsAt: '2026-11-28T15:00:00.000Z', trialDaysLeft: 14 });
    expect((await plan(b.cookie, b.id)).capabilities).toEqual(expect.arrayContaining(['business', 'members', 'documents', 'imports']));
    const personal: string = (await request('GET', '/v1/spaces', undefined, b.cookie)).json().spaces.find((s: { kind: string }) => s.kind === 'personal').id;
    expect(await plan(b.cookie, personal)).toMatchObject({ plan: 'personal', status: 'trial' });
    expect((await sale(b.cookie, b.id, b.ids.cash_register!)).statusCode).toBe(201);
  });

  it('AC-14.5, AC-14.9: on day 15 the space is on Gratis — data intact and readable, new business records refused by the API', async () => {
    const b = await business();
    expect((await sale(b.cookie, b.id, b.ids.cash_register!)).statusCode).toBe(201);
    t.clock.advance(15 * DAY);
    const cookie = await again(b.email);
    expect(await plan(cookie, b.id)).toMatchObject({ plan: 'gratis', status: 'free', trialDaysLeft: 0, capabilities: [] });
    // The preview: everything recorded is still there to read.
    const sales = (await request('GET', `/v1/spaces/${b.id}/sales`, undefined, cookie)).json().sales;
    expect(sales).toHaveLength(1);
    // A new sale is refused by the server, saying what would allow it — and the preview stays.
    const refused = await sale(cookie, b.id, b.ids.cash_register!, '2026-11-29');
    expect(refused.statusCode).toBe(402);
    expect(refused.json().error).toMatchObject({ code: 'plan_required', details: { capability: 'business', plan: 'negocio', current: 'gratis', trialEndedAt: '2026-11-28T15:00:00.000Z' } });
    expect((await request('GET', `/v1/spaces/${b.id}/sales`, undefined, cookie)).json().sales).toHaveLength(1);
    // Nothing was charged: there is nothing that could charge.
    expect(Number(((await t.db.execute(sql`select count(*) as n from space_plans where space_id = ${b.id}`)).rows[0] as { n: string }).n)).toBe(1);
  });

  it('AC-14.7, FR-155: on Gratis, the ledger, available money, export and the audit trail all work — no upgrade prompt', async () => {
    const b = await business();
    t.clock.advance(15 * DAY);
    const cookie = await again(b.email);
    const entry = await request('POST', `/v1/spaces/${b.id}/entries`, { date: '2026-11-29', description: 'Gasto anotado a mano', lines: [{ accountId: b.ids.other_expense, direction: 'debit', amountMinor: '500' }, { accountId: b.ids.cash_register, direction: 'credit', amountMinor: '500' }] }, cookie, { 'idempotency-key': freshKey() });
    expect(entry.statusCode).toBe(201);
    for (const [method, url] of [
      ['GET', `/v1/spaces/${b.id}/available-money`],
      ['GET', `/v1/spaces/${b.id}/audit`],
      ['GET', `/v1/spaces/${b.id}/periods/year`],
      ['POST', `/v1/spaces/${b.id}/export`],
    ] as const) {
      const res = await request(method, url, method === 'POST' ? {} : undefined, cookie);
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).not.toMatch(/plan_required|upgrade/);
    }
  });

  it('AC-14.3: a household on Gratis is a household of one — inviting is refused, and why', async () => {
    const ana = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
    expect((await request('POST', `/v1/spaces/${casa}/invitations`, { email: 'pedro@example.com', role: 'contributor' }, ana)).statusCode).toBe(201);
    t.clock.advance(15 * DAY);
    const cookie = await again('ana@example.com');
    const refused = await request('POST', `/v1/spaces/${casa}/invitations`, { email: 'luis@example.com', role: 'contributor' }, cookie);
    expect(refused.statusCode).toBe(402);
    expect(refused.json().error).toMatchObject({ code: 'plan_required', details: { capability: 'members', plan: 'hogar' } });
  });

  it('FR-156: exactly one reminder, at day 11, to the owner — none before, none after', async () => {
    const b = await business();
    const run = async () => (await request('POST', '/v1/internal/reminders/run', undefined, undefined, { 'x-internal-token': TOKEN })).json();
    const trialMails = () => t.mail.jobs.filter((j) => j.kind === 'trial-ending');
    t.clock.advance(10 * DAY);
    await run();
    expect(trialMails()).toHaveLength(0);
    t.clock.advance(1 * DAY);
    expect((await run()).trialReminders).toBe(2); // the business, and the personal space made at registration
    expect(trialMails().find((j) => j.kind === 'trial-ending' && j.plan === 'negocio')).toMatchObject({ to: b.email, spaceLabel: 'Colmado Doña Rosa', endsAt: '2026-11-28T15:00:00.000Z' });
    await run();
    t.clock.advance(2 * DAY);
    await run();
    t.clock.advance(5 * DAY);
    await run();
    expect(trialMails()).toHaveLength(2);
  });

  it('FR-149, FR-150: the catalogue — four plans, five cadences each paid plan, marked as placeholder prices', async () => {
    const res = await request('GET', '/v1/plans?market=DO');
    expect(res.statusCode).toBe(200);
    const c = res.json().catalogue;
    expect(c).toMatchObject({ version: 1, market: 'DO', currency: 'DOP', placeholder: true });
    expect(c.plans.map((p: { plan: string }) => p.plan)).toEqual(['gratis', 'personal', 'hogar', 'negocio']);
    expect(c.plans[0]).toMatchObject({ unlocks: [], prices: [] });
    for (const p of c.plans.slice(1)) expect(p.prices.map((x: { cadence: string }) => x.cadence)).toEqual([...CADENCES]);
    expect(c.neverGated).toEqual(expect.arrayContaining(['export', 'deletion', 'audit', 'available_money', 'year_review']));
    // A published price is never edited.
    await expect(t.db.execute(sql`update plan_prices set amount_minor = 1 where version = 1`)).rejects.toThrow();
  });

  it('FR-155: no never-gated route carries a plan requirement', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dir = join(__dirname, '../src');
    const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.controller.ts'));
    for (const f of ['export/export.controller.ts', 'deletion/deletion.controller.ts', 'audit/audit.controller.ts', 'auth/auth.controller.ts', 'ledger/ledger.controller.ts', 'periods/periods.controller.ts']) {
      expect(files).toContain(f);
    }
    for (const f of ['export/export.controller.ts', 'deletion/deletion.controller.ts', 'audit/audit.controller.ts', 'auth/auth.controller.ts', 'ledger/ledger.controller.ts']) {
      expect(readFileSync(join(dir, f), 'utf8'), f).not.toContain('@Requires(');
    }
    // In periods, only closing and reopening a business month are gated; the year review is not.
    const periods = readFileSync(join(dir, 'periods/periods.controller.ts'), 'utf8');
    expect(periods.match(/@Requires\('business'\)/g)).toHaveLength(2);
  });

  it('US-078 / AC-14.4, FR-157: a Negocio space downgraded to Gratis — every record readable, new ones of the gated kind refused, nothing deleted, the limit named', async () => {
    const b = await business();
    const key = () => ({ 'idempotency-key': freshKey() });
    expect((await sale(b.cookie, b.id, b.ids.cash_register!)).statusCode).toBe(201);
    await request('POST', `/v1/spaces/${b.id}/customers`, { name: 'Ferretería Juan' }, b.cookie, key());
    await request('POST', `/v1/spaces/${b.id}/suppliers`, { name: 'Distribuidora Corripio' }, b.cookie, key());
    await request('POST', `/v1/spaces/${b.id}/items`, { name: 'Arroz', unit: 'saco', kind: 'tracked', costMinor: '5000', priceMinor: '8000' }, b.cookie, key());
    await request('PUT', `/v1/spaces/${b.id}/budgets/2026-11/${b.ids.other_expense}`, { amountMinor: '100000' }, b.cookie);
    await request('POST', `/v1/spaces/${b.id}/invitations`, { email: 'luis@example.com', role: 'viewer' }, b.cookie);
    const luis = await signedIn('luis@example.com');
    const job = t.mail.jobs.find((j) => j.kind === 'space-invitation');
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, luis);
    const tables = ['sales', 'customers', 'suppliers', 'items', 'budgets', 'memberships', 'journal_entries'];
    const counts = async () => Object.fromEntries(await Promise.all(tables.map(async (x) => [x, Number(((await t.db.execute(sql.raw(`select count(*) as n from ${x} where space_id = '${b.id}'`))).rows[0] as { n: string }).n)] as const)));
    const before = await counts();

    t.clock.advance(15 * DAY);
    const cookie = await again(b.email);
    const report = (await request('GET', `/v1/spaces/${b.id}/plan/downgrade`, undefined, cookie)).json().report;
    expect(report.plan).toMatchObject({ plan: 'gratis', status: 'free' });
    expect(report.kept).toEqual(
      expect.arrayContaining([
        { capability: 'business', kind: 'sales', count: 1 },
        { capability: 'business', kind: 'customers', count: 1 },
        { capability: 'business', kind: 'suppliers', count: 1 },
        { capability: 'business', kind: 'items', count: 1 },
        { capability: 'budgets', kind: 'budgets', count: 1 },
      ]),
    );
    expect(report.members).toEqual({ others: 1, canInvite: false });
    expect(report.deletes).toBe(0);

    // Readable — all of it, by the owner and the member who is still there.
    for (const path of ['sales', 'customers', 'suppliers', 'items', 'budgets?month=2026-11']) {
      expect((await request('GET', `/v1/spaces/${b.id}/${path}`, undefined, cookie)).statusCode, path).toBe(200);
    }
    expect((await request('GET', `/v1/spaces/${b.id}/sales`, undefined, await again('luis@example.com'))).json().sales).toHaveLength(1);
    // New records of every gated kind: refused by the API, each naming what would allow it.
    const refused = [
      await sale(cookie, b.id, b.ids.cash_register!, '2026-11-30'),
      await request('POST', `/v1/spaces/${b.id}/customers`, { name: 'Otro' }, cookie, key()),
      await request('POST', `/v1/spaces/${b.id}/items`, { name: 'Azúcar', unit: 'saco', kind: 'tracked', costMinor: '4000', priceMinor: '6000' }, cookie, key()),
      await request('PUT', `/v1/spaces/${b.id}/budgets/2026-12/${b.ids.other_expense}`, { amountMinor: '100000' }, cookie),
      await request('POST', `/v1/spaces/${b.id}/invitations`, { email: 'ana@example.com', role: 'viewer' }, cookie),
    ];
    expect(refused.map((r) => [r.statusCode, r.json().error.code])).toEqual(Array(5).fill([402, 'plan_required']));
    // The free ledger still takes new entries.
    expect((await request('POST', `/v1/spaces/${b.id}/entries`, { date: '2026-11-30', description: 'Hielo', lines: [{ accountId: b.ids.other_expense, direction: 'debit', amountMinor: '500' }, { accountId: b.ids.cash_register, direction: 'credit', amountMinor: '500' }] }, cookie, key())).statusCode).toBe(201);
    // Nothing deleted.
    const after = await counts();
    expect({ ...after, journal_entries: before.journal_entries }).toEqual(before);
  });
});
