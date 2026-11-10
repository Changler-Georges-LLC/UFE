import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { accounts, journalEntries, journalLines } from '../src/db/schema';
import { FORBIDDEN_RECOMMENDATION_TERMS } from '@ufe/shared';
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
const freshKey = () => `forecast-test-${++keys}-0000`;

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



type Acc = { id: string; templateKey: string | null };
type Assumption = { id: string; kind: string; label: string | null; monthly: string[]; totalMinor: string; sharePercent: number; rank: number; flags: string[]; basis: Record<string, string | number>; override: { excluded: boolean; percent: number } };
type Forecast = {
  months: string[];
  currentCashMinor: string;
  history: { month: string; netMinor: string }[];
  baseline: { method: string; monthsUsed: string[]; monthlyChangeMinor: string; series: string[] } | null;
  projection: { series: string[] } | null;
  evaluation: { months: { month: string; actualMinor: string; baselineMinor: string; forecastMinor: string }[]; forecastErrorMinor: string | null; baselineErrorMinor: string | null; verdict: string; reason: string | null };
  assumptions: Assumption[];
};

async function shop(email = 'pronostico@example.com') {
  const cookie = await signedIn(email);
  const id: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Ferretería Central' }, cookie)).json().space.id;
  const list: Acc[] = (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries(list.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const call = (method: 'GET' | 'POST', path: string, body?: unknown) => request(method, `/v1/spaces/${id}/${path}`, body, cookie, method === 'POST' ? freshKey() : undefined);
  const ok = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const res = await call(method, path, body);
    if (res.statusCode >= 300) throw new Error(`${path}: ${res.body}`);
    return res.json();
  };
  const entry = (date: string, debit: string, credit: string, amountMinor: string) =>
    ok('POST', 'entries', { date, description: 'Movimiento', lines: [{ accountId: ids[debit], direction: 'debit', amountMinor }, { accountId: ids[credit], direction: 'credit', amountMinor }] });
  const forecast = async (query = ''): Promise<Forecast> => ok('GET', `forecast${query}`);
  return { cookie, id, ids, call, ok, entry, forecast };
}

/** Three months of RD$1,000 in and RD$400 out, a customer who pays late, one who does not, a bill, and income that never came. */
async function history() {
  const s = await shop();
  for (const m of ['08', '09', '10']) {
    await s.entry(`2026-${m}-10`, 'cash_register', 'sales', '100000');
    await s.entry(`2026-${m}-20`, 'rent', 'bank', '40000');
  }
  const late = (await s.ok('POST', 'customers', { name: 'Constructora Lenta' })).customer;
  const prompt = (await s.ok('POST', 'customers', { name: 'Ferretería Puntual' })).customer;
  const sale = (customerId: string, soldOn: string, dueOn: string, price: string) =>
    s.ok('POST', 'sales', { kind: 'credit', customerId, soldOn, dueOn, lines: [{ description: 'Cemento', quantity: '1', unitPriceMinor: price }] });
  // Lenta paid September's invoice fifteen days late; Puntual paid on the day.
  const old = (await sale(late.id, '2026-09-01', '2026-09-30', '20000')).sale;
  await s.ok('POST', `sales/${old.id}/payments`, { moneyAccountId: s.ids.bank, paidOn: '2026-10-15' });
  const fine = (await sale(prompt.id, '2026-09-01', '2026-09-30', '20000')).sale;
  await s.ok('POST', `sales/${fine.id}/payments`, { moneyAccountId: s.ids.bank, paidOn: '2026-09-30' });
  await sale(late.id, '2026-11-01', '2026-11-30', '50000');
  await sale(prompt.id, '2026-11-02', '2026-12-15', '30000');
  await s.ok('POST', 'obligations', { kind: 'recurring_bill', payee: 'Edeeste', amountMinor: '8000', cadence: 'monthly', dayOfMonth: 25, startsOn: '2026-11-25' });
  return { ...s, late: late.id as string, prompt: prompt.id as string };
}

// The test clock reads 2026-11-14.
describe('US-125 a forecast that shows what it assumed', () => {
  it('FR-291, AC-29.1: every projection carries its naive baseline, drawn from recent history', async () => {
    const s = await history();
    const f = await s.forecast('?months=3');
    expect(f.months).toEqual(['2026-11', '2026-12', '2027-01']);
    expect(f.baseline).toMatchObject({ method: 'mean_monthly_change', monthsUsed: ['2026-08', '2026-09', '2026-10'] });
    expect(f.baseline!.series).toHaveLength(3);
    expect(f.projection!.series).toHaveLength(3);
    // The baseline is a straight line: the same change each full month.
    const [, b2, b3] = f.baseline!.series.map(BigInt);
    expect(b3! - b2!).toBe(BigInt(f.baseline!.monthlyChangeMinor));
  });

  it('FR-292, AC-29.2: with no history there is no baseline — and so no projection at all', async () => {
    const s = await shop('nuevo@example.com');
    const f = await s.forecast();
    expect(f.baseline).toBeNull();
    expect(f.projection).toBeNull();
  });

  it('FR-293: every input is named and ranked by how much it moves the result', async () => {
    const s = await history();
    const f = await s.forecast();
    expect(f.assumptions.map((a) => a.rank)).toEqual(f.assumptions.map((_, i) => i + 1));
    const weights = f.assumptions.map((a) => a.monthly.reduce((t, v) => t + Math.abs(Number(v)), 0));
    expect([...weights].sort((a, b) => b - a)).toEqual(weights);
    expect(f.assumptions.map((a) => a.kind).sort()).toEqual(['obligation', 'receivable', 'receivable', 'usual_in', 'usual_out']);
    const total = f.assumptions.reduce((t, a) => t + a.sharePercent, 0);
    expect(total).toBeGreaterThanOrEqual(98);
    expect(total).toBeLessThanOrEqual(102);
    // The projection is current cash plus every input, month by month.
    const sum = f.assumptions.reduce((t, a) => t + a.monthly.reduce((u, v) => u + BigInt(v), 0n), 0n);
    expect(BigInt(f.projection!.series.at(-1)!)).toBe(BigInt(f.currentCashMinor) + sum);
  });

  it('AC-29.4, FR-294: counting on a late payer to pay on time is flagged unfunded; income that never came, contradicted', async () => {
    const s = await history();
    const f = await s.forecast();
    const late = f.assumptions.find((a) => a.id === `receivable:${s.late}`)!;
    expect(late).toMatchObject({ flags: ['unfunded'], basis: { averageDaysLate: 15, overdueInvoices: 0 } });
    expect(late.monthly[0]).toBe('50000');
    expect(f.assumptions.find((a) => a.id === `receivable:${s.prompt}`)).toMatchObject({ flags: [], basis: { averageDaysLate: 0 } });
    expect(f.assumptions.find((a) => a.kind === 'obligation')).toMatchObject({ label: 'Edeeste', monthly: ['-8000', '-8000', '-8000'] });
  });

  it('FR-294: in a personal space, income expected again after it failed to come is flagged contradicted', async () => {
    const cookie = await signedIn('persona.pronostico@example.com');
    const id: string = (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces[0].id;
    const list: Acc[] = (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts;
    const ids = Object.fromEntries(list.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
    for (const m of ['08', '09', '10']) {
      await request('POST', `/v1/spaces/${id}/entries`, { date: `2026-${m}-28`, description: 'Sueldo', lines: [{ accountId: ids.bank, direction: 'debit', amountMinor: '3000000' }, { accountId: ids.salary, direction: 'credit', amountMinor: '3000000' }] }, cookie, freshKey());
    }
    await request('POST', `/v1/spaces/${id}/income-rules`, { source: 'Alquiler del apartamento', amountMinor: '1500000', cadence: 'monthly', dayOfMonth: 1, startsOn: '2026-10-01' }, cookie, freshKey());
    const f: Forecast = (await request('GET', `/v1/spaces/${id}/forecast`, undefined, cookie)).json();
    expect(f.baseline).not.toBeNull();
    const rent = f.assumptions.find((a) => a.kind === 'expected_income')!;
    expect(rent).toMatchObject({ label: 'Alquiler del apartamento', flags: ['contradicted'] });
    expect(Number(rent.basis.missedRecently)).toBeGreaterThan(0);
  });

  it('a person can disagree with one input: leave it out, or scale it — the rest stays as it was', async () => {
    const s = await history();
    const base = await s.forecast();
    const late = `receivable:${s.late}`;
    const without = await s.forecast(`?exclude=${late}`);
    expect(BigInt(base.projection!.series[0]!) - BigInt(without.projection!.series[0]!)).toBe(50000n);
    expect(without.assumptions.find((a) => a.id === late)!.override).toEqual({ excluded: true, percent: 0 });
    expect(without.baseline).toEqual(base.baseline);
    const half = await s.forecast(`?scale=${late}=50`);
    expect(BigInt(base.projection!.series[0]!) - BigInt(half.projection!.series[0]!)).toBe(25000n);
    expect((await s.call('GET', 'forecast?scale=nope')).json().error.code).toBe('override_invalid');
    expect((await s.call('GET', 'forecast?months=13')).json().error.code).toBe('months_invalid');
  });

  it('AC-29.5, FR-297: nothing it returns recommends anything', async () => {
    const s = await history();
    const text = JSON.stringify(await s.forecast());
    for (const p of FORBIDDEN_RECOMMENDATION_TERMS) expect(text).not.toMatch(p);
  });
});

describe('US-126 the baseline beside the forecast, and a forecast that must beat it', () => {
  it('FR-298: tested on the last full months, from what was known on each first day — shown only because it beats the straight line', async () => {
    const s = await history();
    const f = await s.forecast();
    expect(f.evaluation.verdict).toBe('beats_baseline');
    expect(f.evaluation.months.map((m) => m.month)).toEqual(['2026-09', '2026-10']);
    // October: the late customer's September invoice, open on the 1st, was collected — the forecast knew; the line did not.
    const oct = f.evaluation.months[1]!;
    expect(oct).toMatchObject({ actualMinor: '80000', forecastMinor: '80000' });
    expect(BigInt(f.evaluation.forecastErrorMinor!)).toBeLessThan(BigInt(f.evaluation.baselineErrorMinor!));
    expect(f.projection).not.toBeNull();
  });

  it('FR-298: a forecast that cannot beat its baseline is withdrawn — not shown with a warning — and the baseline stays', async () => {
    const s = await shop('constante@example.com');
    for (const m of ['07', '08', '09', '10']) {
      await s.entry(`2026-${m}-10`, 'cash_register', 'sales', '100000');
      await s.entry(`2026-${m}-20`, 'rent', 'bank', '40000');
    }
    const f = await s.forecast();
    expect(f.evaluation).toMatchObject({ verdict: 'withdrawn', reason: 'does_not_beat_baseline' });
    expect(f.evaluation.months).toHaveLength(3);
    expect(f.evaluation.forecastErrorMinor).toBe(f.evaluation.baselineErrorMinor);
    expect(f.projection).toBeNull();
    // AC-29.1: what is shown is the baseline.
    expect(f.baseline!.series).toHaveLength(3);
  });

  it('FR-298: with no month to test it on, it has not shown it beats anything — withdrawn too', async () => {
    const s = await shop('reciente@example.com');
    await s.entry('2026-10-10', 'cash_register', 'sales', '100000');
    const f = await s.forecast();
    expect(f.evaluation).toMatchObject({ verdict: 'withdrawn', reason: 'untested', months: [] });
    expect(f.baseline).not.toBeNull();
    expect(f.projection).toBeNull();
  });

  it('the test uses only what was known then: an invoice raised mid-month is not counted for that month', async () => {
    const s = await shop('sin-trampa@example.com');
    for (const m of ['08', '09', '10']) await s.entry(`2026-${m}-10`, 'cash_register', 'sales', '100000');
    const c = (await s.ok('POST', 'customers', { name: 'Cliente Nuevo' })).customer;
    const sale = (await s.ok('POST', 'sales', { kind: 'credit', customerId: c.id, soldOn: '2026-10-05', dueOn: '2026-10-25', lines: [{ description: 'X', quantity: '1', unitPriceMinor: '50000' }] })).sale;
    await s.ok('POST', `sales/${sale.id}/payments`, { moneyAccountId: s.ids.bank, paidOn: '2026-10-25' });
    const oct = (await s.forecast()).evaluation.months.find((m) => m.month === '2026-10')!;
    expect(oct).toMatchObject({ actualMinor: '150000', forecastMinor: '100000' });
  });
});

type Scenario = {
  id: string;
  name: string;
  versions: { version: number; asOf: string; overrides: { exclude: string[]; scale: Record<string, number> }; assumptions: { id: string; excluded: boolean; percent: number }[]; comparison: { month: string; scenarioMinor: string; baselineMinor: string; actualMinor: string | null; complete: boolean }[] }[];
};

const ledgerHash = async (spaceId: string) =>
  (
    await t.db.execute(sql`
      select md5(coalesce(string_agg(e.id::text || e.entry_date || e.description || l.account_id || l.direction || l.amount_minor, ',' order by e.id, l.line_no), '')) as h
        from journal_entries e join journal_lines l on l.entry_id = e.id where e.space_id = ${spaceId}
    `)
  ).rows[0];

describe('US-127 a scenario saved, versioned, and held against what happened', () => {
  it('AC-29.3, FR-295: saving a scenario and its versions leaves the ledger exactly as it was', async () => {
    const s = await history();
    const before = await ledgerHash(s.id);
    const late = `receivable:${s.late}`;
    await s.ok('POST', 'scenarios', { name: 'Si Lenta no paga', months: 3, exclude: [late] });
    const [sc] = (await s.ok('GET', 'scenarios')).scenarios as Scenario[];
    await s.ok('POST', `scenarios/${sc!.id}/versions`, { scale: { usual_out: 120 }, note: 'Con más gastos' });
    expect(await ledgerHash(s.id)).toEqual(before);
  });

  it('FR-296: each version is kept as saved — its inputs, its path, and the baseline beside it', async () => {
    const s = await history();
    const late = `receivable:${s.late}`;
    const { scenarios } = await s.ok('POST', 'scenarios', { name: 'Si Lenta no paga', exclude: [late] });
    const v1 = (scenarios as Scenario[])[0]!.versions[0]!;
    expect(v1).toMatchObject({ version: 1, asOf: '2026-11-14', overrides: { exclude: [late], scale: {} } });
    expect(v1.assumptions.find((a) => a.id === late)).toMatchObject({ excluded: true, percent: 0 });
    expect(v1.comparison).toHaveLength(3);
    for (const c of v1.comparison) expect(c.baselineMinor).toMatch(/^-?\d+$/);
    const id = (scenarios as Scenario[])[0]!.id;
    const after = ((await s.ok('POST', `scenarios/${id}/versions`, { exclude: [] })).scenarios as Scenario[])[0]!;
    expect(after.versions.map((v) => [v.version, v.overrides.exclude])).toEqual([
      [1, [late]],
      [2, []],
    ]);
    // Without Lenta's RD$500, the first month ends RD$500 lower.
    expect(BigInt(after.versions[1]!.comparison[0]!.scenarioMinor) - BigInt(after.versions[0]!.comparison[0]!.scenarioMinor)).toBe(50000n);
    await expect(t.db.execute(sql`update scenario_versions set series = '[]'::jsonb where scenario_id = ${id}`)).rejects.toThrow();
  });

  it('FR-296: once a month has passed, it is held against what the money really did', async () => {
    const s = await history();
    await s.ok('POST', 'scenarios', { name: 'Tal como va' });
    let sc = ((await s.ok('GET', 'scenarios')).scenarios as Scenario[])[0]!;
    expect(sc.versions[0]!.comparison[0]).toMatchObject({ month: '2026-11', complete: false });
    expect(sc.versions[0]!.comparison[1]!.actualMinor).toBeNull();
    t.clock.advance(20 * 86_400_000);
    await s.entry('2026-11-20', 'cash_register', 'sales', '7000');
    sc = ((await s.ok('GET', 'scenarios')).scenarios as Scenario[])[0]!;
    const nov = sc.versions[0]!.comparison[0]!;
    expect(nov.complete).toBe(true);
    const cash = (await s.ok('GET', 'forecast')).currentCashMinor as string;
    expect(nov.actualMinor).toBe(cash);
  });

  it('a scenario is the person’s own: it can be saved when the forecast is withdrawn — but never without a baseline', async () => {
    const steady = await shop('constante2@example.com');
    for (const m of ['07', '08', '09', '10']) await steady.entry(`2026-${m}-10`, 'cash_register', 'sales', '100000');
    expect((await steady.forecast()).projection).toBeNull();
    const saved = (await steady.ok('POST', 'scenarios', { name: 'Igual que siempre' })).scenarios as Scenario[];
    expect(saved[0]!.versions[0]!.comparison).toHaveLength(3);
    const fresh = await shop('sin-historia@example.com');
    expect((await fresh.call('POST', 'scenarios', { name: 'Nada' })).json().error.code).toBe('baseline_required');
    expect((await fresh.call('POST', 'scenarios', { name: 'Mal', scale: { usual_in: 999 } })).statusCode).toBe(400);
  });

  it('AC-29.5, FR-297: nothing about scenarios recommends one', async () => {
    const s = await history();
    await s.ok('POST', 'scenarios', { name: 'A' });
    await s.ok('POST', 'scenarios', { name: 'B', exclude: [`receivable:${s.late}`] });
    const text = JSON.stringify(await s.ok('GET', 'scenarios'));
    for (const p of FORBIDDEN_RECOMMENDATION_TERMS) expect(text).not.toMatch(p);
  });
});

