import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { controlIncidents, sales } from '../src/db/schema';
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
const freshKey = () => `controls-test-${++keys}-0000`;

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


async function business() {
  const cookie = await signedIn('dona@example.com');
  const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  const ids = Object.fromEntries(
    ((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as Acc[]).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id]),
  ) as Record<string, string>;
  const customer = (await request('POST', `/v1/spaces/${space}/customers`, { name: 'Ferretería Juan' }, cookie, freshKey())).json().customer.id as string;
  const supplier = (await request('POST', `/v1/spaces/${space}/suppliers`, { name: 'Distribuidora Corripio' }, cookie, freshKey())).json().supplier.id as string;
  const post = (path: string, body: Record<string, unknown>) => request('POST', `/v1/spaces/${space}/${path}`, body, cookie, freshKey());
  const credit = (unitPriceMinor: string, quantity = '1') =>
    post('sales', { kind: 'credit', customerId: customer, soldOn: '2026-11-10', lines: [{ description: 'Cemento', quantity, unitPriceMinor }] });
  const cash = () => post('sales', { kind: 'cash', moneyAccountId: ids.cash_register, soldOn: '2026-11-10', lines: [{ description: 'Refresco', quantity: '1', unitPriceMinor: '5000' }] });
  const bill = (amountMinor: string) => post('bills', { supplierId: supplier, billedOn: '2026-11-05', lines: [{ description: 'Mercancía', amountMinor }] });
  const controls = async () => (await request('GET', `/v1/spaces/${space}/controls`, undefined, cookie)).json();
  const recheck = async () => (await request('POST', `/v1/spaces/${space}/controls/check`, undefined, cookie)).json();
  return { cookie, space, ids, post, credit, cash, bill, controls, recheck };
}

/** A small seeded generator, so a failing sequence can be replayed exactly. */
function prng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// The test clock reads 2026-11-14.
describe('US-046 the controls are checked after every posting', () => {
  it('AC-08.5: across forty generated sale and payment sequences, the receivable control equals the open receivables every time', async () => {
    const b = await business();
    const rand = prng(46);
    const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    let openReceivables = 0n;
    let openPayables = 0n;
    const expectControls = async (step: string) => {
      const c = await b.controls();
      expect(c.blocked, step).toBe(false);
      expect(c.controls, step).toEqual([
        { control: 'receivables', ledgerMinor: openReceivables.toString(), openItemsMinor: openReceivables.toString(), matches: true },
        { control: 'payables', ledgerMinor: openPayables.toString(), openItemsMinor: openPayables.toString(), matches: true },
        { control: 'inventory', ledgerMinor: '0', openItemsMinor: '0', matches: true },
      ]);
    };
    for (let n = 1; n <= 40; n++) {
      const sale = (await b.credit(String(between(1, 5000) * 100), String(between(1, 12)))).json().sale;
      let owed = BigInt(sale.totalMinor);
      openReceivables += owed;
      await expectControls(`sequence ${n}: sale`);
      for (let p = between(0, 3); p > 0 && owed > 0n; p--) {
        const last = rand() < 0.3;
        const discount = last && rand() < 0.5 ? owed / 20n : 0n;
        const amount = last ? owed - discount : (owed * BigInt(between(1, 60))) / 100n || owed;
        const res = await b.post(`sales/${sale.id}/payments`, { moneyAccountId: b.ids.bank, amountMinor: amount.toString(), discountMinor: discount.toString() });
        expect(res.statusCode, `sequence ${n}: payment`).toBe(201);
        owed -= amount + discount;
        openReceivables -= amount + discount;
        await expectControls(`sequence ${n}: payment`);
      }
      if (owed > 0n && rand() < 0.15) {
        expect((await b.post(`sales/${sale.id}/write-off`, { reason: 'customer_unreachable' })).statusCode).toBe(200);
        openReceivables -= owed;
        await expectControls(`sequence ${n}: write-off`);
      }
      if (n % 4 === 0) {
        const billed = (await b.bill(String(between(1, 900) * 100))).json().bill;
        openPayables += BigInt(billed.totalMinor);
        await expectControls(`sequence ${n}: bill`);
        if (rand() < 0.5) {
          const paid = BigInt(billed.totalMinor) / 2n;
          await b.post(`bills/${billed.id}/payments`, { moneyAccountId: b.ids.bank, amountMinor: paid.toString() });
          openPayables -= paid;
          await expectControls(`sequence ${n}: bill payment`);
        }
      }
    }
    // The control equals what the invoices themselves say is open.
    const month = (await request('GET', `/v1/spaces/${b.space}/sales?month=2026-11`, undefined, b.cookie)).json();
    const open = (month.sales as { kind: string; state: string; outstandingMinor: string }[])
      .filter((s) => s.kind === 'credit' && s.state !== 'written_off')
      .reduce((sum, s) => sum + BigInt(s.outstandingMinor), 0n);
    expect(open).toBe(openReceivables);
  }, 120_000);

  it('AC-08.6: a corrupted receivable fails the next posting, blocks posting and raises an incident', async () => {
    const b = await business();
    const sale = (await b.credit('1200000')).json().sale;
    // Someone changes an invoice behind the ledger's back.
    await t.db.update(sales).set({ totalMinor: sql`${sales.totalMinor} + 50000` }).where(eq(sales.id, sale.id));

    // The next posting — even one that never touches receivables — is refused, and writes nothing.
    const refused = await b.cash();
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({
      code: 'control_mismatch',
      details: { controls: expect.arrayContaining([{ control: 'receivables', ledgerMinor: '1200000', openItemsMinor: '1250000' }]) },
    });
    const month = (await request('GET', `/v1/spaces/${b.space}/sales?month=2026-11`, undefined, b.cookie)).json();
    expect(month.sales).toHaveLength(1);

    const incident = await b.controls();
    expect(incident.blocked).toBe(true);
    expect(incident.incidents).toEqual([expect.objectContaining({ control: 'receivables', ledgerMinor: '1200000', openItemsMinor: '1250000', resolvedAt: null })]);

    // Blocked: nothing posts — sales, bills or a plain entry — while the incident is open.
    expect((await b.bill('80000')).json().error.code).toBe('controls_blocked');
    expect((await b.post('entries', { date: '2026-11-12', description: 'Luz', lines: [{ accountId: b.ids.rent, direction: 'debit', amountMinor: '100' }, { accountId: b.ids.bank, direction: 'credit', amountMinor: '100' }] })).json().error.code).toBe('controls_blocked');
    // A re-check while it is still wrong resolves nothing, and raises no second incident.
    expect((await b.recheck()).blocked).toBe(true);
    expect(await t.db.select().from(controlIncidents)).toHaveLength(1);

    // Repaired, re-checked: the incident closes, and posting resumes.
    await t.db.update(sales).set({ totalMinor: 1200000n }).where(eq(sales.id, sale.id));
    const resolved = await b.recheck();
    expect(resolved.blocked).toBe(false);
    expect(resolved.incidents[0].resolvedAt).not.toBeNull();
    expect((await b.cash()).statusCode).toBe(201);
  });

  it('receivables and payables move only through invoices and bills', async () => {
    const b = await business();
    const entry = (lines: { accountId: string | undefined; direction: string }[]) =>
      b.post('entries', { date: '2026-11-12', description: 'Ajuste', lines: lines.map((l) => ({ ...l, amountMinor: '1000' })) });
    expect((await entry([{ accountId: b.ids.receivables, direction: 'debit' }, { accountId: b.ids.sales, direction: 'credit' }])).json().error.code).toBe('control_account');
    expect((await entry([{ accountId: b.ids.bank, direction: 'debit' }, { accountId: b.ids.payables, direction: 'credit' }])).json().error.code).toBe('control_account');
    // Reversing an invoice's entry would leave the invoice open with nothing behind it.
    const sale = (await b.credit('1200000')).json().sale;
    const [row] = await t.db.select({ entryId: sales.entryId }).from(sales).where(eq(sales.id, sale.id));
    expect((await b.post(`entries/${row!.entryId}/reversal`, { reason: 'duplicate' })).json().error.code).toBe('control_account');
    expect((await b.controls()).controls.every((c: { matches: boolean }) => c.matches)).toBe(true);
  });

  it('belongs to a business', async () => {
    const b = await business();
    const own = ((await request('GET', '/v1/spaces', undefined, b.cookie)).json().spaces as { id: string; kind: string }[]).find((s) => s.kind === 'personal')!.id;
    expect((await request('GET', `/v1/spaces/${own}/controls`, undefined, b.cookie)).json().error.code).toBe('business_only');
    const outsider = await signedIn('pedro@example.com');
    expect((await request('GET', `/v1/spaces/${b.space}/controls`, undefined, outsider)).statusCode).toBe(403);
  });
});
