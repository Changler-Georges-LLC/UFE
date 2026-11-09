import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { ConnectionProviders, FakeConnectionProviders } from '../src/connections/connection-provider';
import { ConnectionsService } from '../src/connections/connections.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string, headers: Record<string, string> = {}) {
  return t.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...headers } });
}

async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

type Confirmation = {
  id: string;
  paymentRef: string;
  payee: string;
  amountMinor: string;
  paidOn: string;
  status: string;
  label: string | null;
  history: { status: string }[];
  recorded: { obligationId: string; scheduledOn: string; spendId: string | null } | null;
  candidates: { obligationId: string; scheduledOn: string; payee: string; sameAmount: boolean }[];
};

/** Paula's own space (or her business), connected to the pretend payment provider and read once — on 2026-11-14. */
async function setup(kind: 'personal' | 'business' = 'personal') {
  const cookie = await signedIn('paula@example.com');
  const space: string =
    kind === 'personal' ? (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId : (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Paula' }, cookie)).json().space.id;
  const accounts = async () => (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string; balanceMinor: string }[];
  const ids = Object.fromEntries((await accounts()).map((a) => [a.templateKey, a.id]));
  const version = (await request('GET', `/v1/spaces/${space}/connections/notice?provider=fake_payments&scopes=payment_confirmations`, undefined, cookie)).json().notice.version;
  const conn = await request('POST', `/v1/spaces/${space}/connections`, { provider: 'fake_payments', scopes: ['payment_confirmations'], noticeVersion: version, accepted: true }, cookie);
  if (conn.statusCode !== 201) throw new Error(conn.body);
  const connectionId: string = conn.json().connection.id;
  const fake = t.app.get(ConnectionProviders) as FakeConnectionProviders;
  const service = t.app.get(ConnectionsService);
  await service.read(connectionId);
  // A later read, an hour on: the provider's reports have an order.
  const read = () => {
    t.clock.advance(3_600_000);
    return service.read(connectionId);
  };
  const list = async () => (await request('GET', `/v1/spaces/${space}/payment-confirmations`, undefined, cookie)).json().confirmations as Confirmation[];
  const bill = async (payee: string, amountMinor: string) => {
    const res = await request(
      'POST',
      `/v1/spaces/${space}/obligations`,
      { kind: 'recurring_bill', payee, amountMinor, cadence: 'monthly', dayOfMonth: 15, startsOn: '2026-11-01' },
      cookie,
      { 'idempotency-key': randomUUID() },
    );
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().obligation.id as string;
  };
  const record = (factId: string, body: Record<string, unknown>) => request('POST', `/v1/spaces/${space}/payment-confirmations/${factId}/record`, body, cookie);
  return { cookie, space, ids, accounts, connectionId, fake, read, list, bill, record };
}

describe('US-116 payment confirmations recorded, never initiated', () => {
  it('AC-26.1: a confirmation is labelled provider-verified; one the provider has not confirmed is shown as its status, never as paid', async () => {
    const s = await setup();
    const list = await s.list();
    expect(list.map((c) => [c.payee, c.amountMinor, c.paidOn, c.status, c.label])).toEqual([
      ['EDESUR', '245000', '2026-11-14', 'confirmed', 'provider_verified'],
      ['CLARO', '180000', '2026-11-14', 'pending', null],
    ]);
    // US-106 still holds: the business wallet's payments never reach a personal space.
    expect(list.every((c) => c.paymentRef.startsWith('pay-wal-1-'))).toBe(true);
  });

  it('FR-264: recorded against the bill it paid — the amount and date are the provider’s; nothing is posted unless an account is named', async () => {
    const s = await setup();
    const edesur = await s.bill('Edesur', '245000');
    const other = await s.bill('Agua', '90000');
    const before = await s.accounts();
    const [confirmed] = await s.list();
    // The bill with the same amount and name comes first.
    expect(confirmed!.candidates[0]).toMatchObject({ obligationId: edesur, scheduledOn: '2026-11-15', sameAmount: true });
    expect(confirmed!.candidates.map((c) => c.obligationId)).toContain(other);

    const res = await s.record(confirmed!.id, { obligationId: edesur, scheduledOn: '2026-11-15' });
    expect(res.statusCode).toBe(200);
    expect(res.json().instance).toMatchObject({ state: 'paid', provenance: 'provider_verified', confirmationFactId: confirmed!.id, paidOn: '2026-11-14', spendId: null });
    expect(await s.accounts()).toEqual(before);
    expect((await s.list())[0]).toMatchObject({ recorded: { obligationId: edesur, scheduledOn: '2026-11-15', spendId: null }, candidates: [] });

    // One confirmation pays one bill.
    expect((await s.record(confirmed!.id, { obligationId: other, scheduledOn: '2026-11-15' })).json().error.code).toBe('confirmation_already_recorded');
  });

  it('FR-269: a pending payment cannot be recorded as paid — not through the API, not in the database; once confirmed, it can, with its history kept', async () => {
    const s = await setup();
    const claro = await s.bill('Claro', '180000');
    const [, pending] = await s.list();
    expect(pending!.candidates).toEqual([]);
    const refused = await s.record(pending!.id, { obligationId: claro, scheduledOn: '2026-11-15' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'confirmation_not_verified', details: { status: 'pending' } });
    // The release gate's zero unconfirmed postings, at the data layer.
    const userId: string = (await request('GET', '/v1/auth/session', undefined, s.cookie)).json().user.id;
    await expect(
      t.db.execute(
        sql`insert into obligation_instances (space_id, obligation_id, due_on, state, provenance, paid_on, confirmation_fact_id, actor_user_id, settled_at) values (${s.space}, ${claro}, '2026-11-15', 'paid', 'provider_verified', '2026-11-14', ${pending!.id}, ${userId}, now())`,
      ),
    ).rejects.toMatchObject({ cause: { code: 'UF016' } });

    s.fake.secondPaymentStatus = 'confirmed';
    await s.read();
    const [, now] = await s.list();
    expect(now).toMatchObject({ paymentRef: pending!.paymentRef, status: 'confirmed', label: 'provider_verified', history: [{ status: 'pending' }, { status: 'confirmed' }] });
    expect(now!.id).not.toBe(pending!.id);
    // The old report still says pending, and stays refused.
    expect((await s.record(pending!.id, { obligationId: claro, scheduledOn: '2026-11-15' })).json().error.code).toBe('confirmation_not_verified');

    // Named an account, the purchase is posted from the confirmation — no retyping.
    const bank = (await s.accounts()).find((a) => a.templateKey === 'bank')!.balanceMinor;
    const res = await s.record(now!.id, { obligationId: claro, scheduledOn: '2026-11-15', paymentAccountId: s.ids.bank });
    expect(res.statusCode).toBe(200);
    expect(res.json().instance).toMatchObject({ state: 'paid', provenance: 'provider_verified', amountMinor: '180000' });
    expect(res.json().instance.spendId).toEqual(expect.any(String));
    expect(BigInt((await s.accounts()).find((a) => a.templateKey === 'bank')!.balanceMinor)).toBe(BigInt(bank) - 180000n);
  });

  it('FR-269: confirmed and then reversed, the provider’s latest word wins — it is not recorded as paid', async () => {
    const s = await setup();
    const claro = await s.bill('Claro', '180000');
    s.fake.secondPaymentStatus = 'confirmed';
    await s.read();
    const confirmed = (await s.list()).find((c) => c.payee === 'CLARO')!;
    s.fake.secondPaymentStatus = 'reversed';
    await s.read();
    const reversed = (await s.list()).find((c) => c.payee === 'CLARO')!;
    expect(reversed).toMatchObject({ status: 'reversed', label: null, candidates: [], history: [{ status: 'pending' }, { status: 'confirmed' }, { status: 'reversed' }] });
    expect((await s.record(confirmed.id, { obligationId: claro, scheduledOn: '2026-11-15' })).json().error).toMatchObject({ code: 'confirmation_not_verified', details: { status: 'reversed' } });
  });

  it('AC-26.1: no endpoint exists to start, change, cancel or retry a payment — and a provider cannot be asked to', async () => {
    const routes = (t.app.getHttpAdapter().getInstance() as { printRoutes(o: { commonPrefix: boolean }): string }).printRoutes({ commonPrefix: false });
    const lines = routes.split('\n').filter((l) => l.includes('payment-confirmations'));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatch(/payment-confirmations(\s|\/:factId\/record\s)/);
    expect(routes).not.toMatch(/initiat|retry|payouts?\b|send-payment/i);
    // Nothing under a connection acts on a payment either: it is linked, read, revoked, re-consented.
    const actions = [...routes.matchAll(/\/:connectionId\/(\w+)/g)].map((m) => m[1]).sort();
    expect([...new Set(actions)]).toEqual(['links', 'notice', 'reconsent', 'revoke']);
    // The whole of what UFE may ask a provider.
    const asks = Object.getOwnPropertyNames(ConnectionProviders.prototype).filter((n) => n !== 'constructor');
    expect(asks.sort()).toEqual([]);
    const fake = Object.getOwnPropertyNames(FakeConnectionProviders.prototype).filter((n) => n !== 'constructor');
    expect(fake.sort()).toEqual(['authorize', 'fetch', 'list', 'payments']);
  });

  it('only people in the space see its confirmations, and only those who post can record them', async () => {
    const s = await setup();
    const stranger = await signedIn('otro@example.com');
    expect((await request('GET', `/v1/spaces/${s.space}/payment-confirmations`, undefined, stranger)).statusCode).toBe(403);
    const [confirmed] = await s.list();
    const edesur = await s.bill('Edesur', '245000');
    expect((await request('POST', `/v1/spaces/${s.space}/payment-confirmations/${confirmed!.id}/record`, { obligationId: edesur, scheduledOn: '2026-11-15' }, stranger)).statusCode).toBe(403);
    expect((await s.record(randomUUID(), { obligationId: edesur, scheduledOn: '2026-11-15' })).json().error.code).toBe('confirmation_not_found');
    expect((await s.record(confirmed!.id, { obligationId: edesur, scheduledOn: '2026-11-15', amountMinor: '1' })).statusCode).toBe(400);
  });

  it('a restored copy keeps the bill paid on its date, without pointing at a confirmation it does not carry', async () => {
    const s = await setup('business');
    const caasd = await s.bill('CAASD', '512000');
    const altice = await s.bill('Altice', '399000');
    s.fake.secondPaymentStatus = 'confirmed';
    await s.read();
    const [caasdC, alticeC] = await s.list();
    expect([caasdC!.payee, alticeC!.payee]).toEqual(['CAASD', 'ALTICE']);
    expect((await s.record(caasdC!.id, { obligationId: caasd, scheduledOn: '2026-11-15' })).statusCode).toBe(200);
    expect((await s.record(alticeC!.id, { obligationId: altice, scheduledOn: '2026-11-15', paymentAccountId: s.ids.bank })).statusCode).toBe(200);
    const archive = (await request('POST', `/v1/spaces/${s.space}/export`, {}, s.cookie)).rawPayload;
    const res = await t.app.inject({ method: 'POST', url: '/v1/restore', payload: archive, headers: { cookie: `${SESSION_COOKIE}=${s.cookie}`, 'content-type': 'application/zip' } });
    expect(res.statusCode).toBe(201);
    const restored: string = res.json().spaces[0].id;
    const rows = (await t.db.execute(sql`select o.payee, i.provenance, i.paid_on, i.confirmation_fact_id, i.spend_id is not null as posted from obligation_instances i join obligations o on o.id = i.obligation_id where i.space_id = ${restored} order by o.payee`)).rows;
    expect(rows).toEqual([
      { payee: 'Altice', provenance: 'ledger', paid_on: '2026-11-14', confirmation_fact_id: null, posted: true },
      { payee: 'CAASD', provenance: 'user_reported', paid_on: '2026-11-14', confirmation_fact_id: null, posted: false },
    ]);
  });
});
