import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { RulesService } from '../src/rules/rules.service';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const TOKEN = 'internal-test-token-0123456789';
const internal = { 'x-internal-token': TOKEN };
let t: TestApp;

beforeEach(async () => {
  t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `payroll-test-${++keys}-0000`;

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string, key?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...(key ? { 'idempotency-key': key } : {}) },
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

async function business(email = 'dona@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  const list = async () => (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null; balanceMinor: string }[];
  const balance = async (key: string) => (await list()).find((a) => a.templateKey === key)!.balanceMinor;
  const hire = async (body: Record<string, unknown>) => {
    const res = await request('POST', `/v1/spaces/${space}/employees`, { startedOn: '2026-01-01', frequency: 'monthly', ...body }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().employee;
  };
  const run = (body: Record<string, unknown>) => request('POST', `/v1/spaces/${space}/payroll-runs`, { period: '2026-11', frequency: 'monthly', payDate: '2026-11-14', ...body }, cookie, freshKey());
  const act = (id: string, what: 'finalise' | 'discard') => request('POST', `/v1/spaces/${space}/payroll-runs/${id}/${what}`, undefined, cookie);
  return { cookie, space, balance, hire, run, act };
}

type Slip = { employee: { name: string }; grossMinor: string; sfsEmployeeMinor: string; afpEmployeeMinor: string; isrMinor: string; netMinor: string; sfsEmployerMinor: string; afpEmployerMinor: string; employerCostMinor: string; tss: { version: number; title: string }; isr: { version: number } };

// The test clock reads 2026-11-14.
describe('US-097 payslips that state the rule version used', () => {
  it('FR-209, FR-215: each payslip is drawn from the TSS and ISR rule sets in force, and names them', async () => {
    const b = await business();
    await b.hire({ name: 'Ana Pérez', taxId: '001-1391825-4', monthlySalaryMinor: '8500000' });
    await b.hire({ name: 'Luis Gómez', monthlySalaryMinor: '3000000' });
    await b.hire({ name: 'Quincenal', monthlySalaryMinor: '5000000', frequency: 'twice_monthly' });
    const res = await b.run({});
    expect(res.statusCode).toBe(201);
    const run = res.json().run;
    expect(run).toMatchObject({ status: 'draft', period: '2026-11', part: 0, signed: false, tss: { version: 1 }, isr: { version: 1 } });
    // Only the monthly employees are in a monthly run.
    expect(run.payslips.map((p: Slip) => p.employee.name)).toEqual(['Ana Pérez', 'Luis Gómez']);
    const ana = run.payslips[0] as Slip;
    expect(ana).toMatchObject({ grossMinor: '8500000', sfsEmployeeMinor: '258400', afpEmployeeMinor: '243950', isrMinor: '857706', netMinor: '7139944', sfsEmployerMinor: '602650', afpEmployerMinor: '603500', tss: { version: 1 }, isr: { version: 1 } });
    // US-099: what she costs is not what she receives.
    expect(ana.employerCostMinor).toBe(String(8500000 + 602650 + 603500));
    expect(run.employerCostMinor).toBe(String(BigInt(run.grossMinor) + BigInt(run.employerContributionsMinor)));
    expect((run.payslips[1] as Slip).isrMinor).toBe('0');
  });

  it('a quincena run pays half the month to quincena employees; the two halves make the month exactly', async () => {
    const b = await business();
    await b.hire({ name: 'Quincenal', monthlySalaryMinor: '5000001', frequency: 'twice_monthly' });
    const one = (await b.run({ frequency: 'twice_monthly', part: 1 })).json().run;
    const two = (await b.run({ frequency: 'twice_monthly', part: 2 })).json().run;
    expect(BigInt(one.grossMinor) + BigInt(two.grossMinor)).toBe(5000001n);
    expect(one.grossMinor).toBe('2500001');
    expect(BigInt(one.payslips[0].sfsEmployeeMinor) + BigInt(two.payslips[0].sfsEmployeeMinor)).toBe(152000n);
    expect((await b.run({ frequency: 'twice_monthly', part: 1 })).json().error.code).toBe('payroll_run_exists');
    expect((await b.run({ frequency: 'twice_monthly' })).json().error.code).toBe('validation_failed');
    expect((await b.run({ period: '2026-12', frequency: 'monthly' })).json().error.code).toBe('payroll_no_employees');
  });

  it('FR-216: finalising posts wages and the employer’s part as cost, and the TSS, the ISR and the net as owed', async () => {
    const b = await business();
    await b.hire({ name: 'Ana Pérez', monthlySalaryMinor: '8500000' });
    const run = (await b.run({})).json().run;
    const done = await b.act(run.id, 'finalise');
    expect(done.statusCode).toBe(200);
    expect(done.json().run).toMatchObject({ status: 'finalised', entryId: expect.any(String) });
    expect(await b.balance('wages')).toBe('8500000');
    expect(await b.balance('employer_contributions')).toBe('1206150');
    expect(await b.balance('tss_payable')).toBe(String(258400 + 243950 + 602650 + 603500));
    expect(await b.balance('isr_withheld_payable')).toBe('857706');
    expect(await b.balance('wages_payable')).toBe('7139944');
    // Finalised is history: not discarded, not edited — not even in the database.
    expect((await b.act(run.id, 'discard')).json().error.code).toBe('payroll_run_finalised');
    await expect(t.db.execute(sql`update payroll_payslips set gross_minor = 1 where run_id = ${run.id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`update payroll_runs set period = '2026-10' where id = ${run.id}`)).rejects.toThrow();
    expect((await b.act(run.id, 'finalise')).json().run.status).toBe('finalised');
  });

  it('AC-20.3: a run whose figures differ from its payslips is refused, and the difference is named', async () => {
    const b = await business();
    await b.hire({ name: 'Ana Pérez', monthlySalaryMinor: '8500000' });
    const run = (await b.run({})).json().run;
    await t.db.execute(sql`update payroll_runs set gross_minor = gross_minor + 100, net_minor = net_minor + 100 where id = ${run.id}`);
    const refused = await b.act(run.id, 'finalise');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'payroll_mismatch', details: { differences: [{ figure: 'grossMinor', run: '8500100', payslips: '8500000' }, { figure: 'netMinor' }] } });
    expect(await b.balance('wages')).toBe('0');
    // And the database will not mark it finalised either.
    await expect(t.db.execute(sql`update payroll_runs set status = 'finalised', entry_id = (select id from journal_entries limit 1), finalised_at = now() where id = ${run.id}`)).rejects.toThrow();
    // A draft is worked again by discarding it.
    expect((await b.act(run.id, 'discard')).statusCode).toBe(204);
    expect((await b.run({})).statusCode).toBe(201);
  });

  it('FR-217: a raise is new terms from its date — the old terms stay, and the run uses the terms in force', async () => {
    const b = await business();
    const ana = await b.hire({ name: 'Ana Pérez', monthlySalaryMinor: '6000000' });
    const raised = await request('POST', `/v1/spaces/${b.space}/employees/${ana.id}/terms`, { effectiveFrom: '2026-11-01', monthlySalaryMinor: '7000000', frequency: 'monthly' }, b.cookie);
    expect(raised.statusCode).toBe(201);
    expect(raised.json().employee.terms.map((x: { monthlySalaryMinor: string }) => x.monthlySalaryMinor)).toEqual(['7000000', '6000000']);
    expect(raised.json().employee.current.monthlySalaryMinor).toBe('7000000');
    expect((await b.run({ period: '2026-10', payDate: '2026-10-31' })).json().run.payslips[0].grossMinor).toBe('6000000');
    expect((await b.run({})).json().run.payslips[0].grossMinor).toBe('7000000');
    expect((await request('POST', `/v1/spaces/${b.space}/employees/${ana.id}/terms`, { effectiveFrom: '2026-11-01', monthlySalaryMinor: '1', frequency: 'monthly' }, b.cookie)).json().error.code).toBe('terms_exist');
    await expect(t.db.execute(sql`update employee_terms set monthly_salary_minor = 1 where employee_id = ${ana.id}`)).rejects.toThrow();
    // Leaving: once, and the next run leaves them out.
    expect((await request('POST', `/v1/spaces/${b.space}/employees/${ana.id}/end`, { endedOn: '2026-11-30' }, b.cookie)).json().employee.endedOn).toBe('2026-11-30');
    expect((await request('POST', `/v1/spaces/${b.space}/employees/${ana.id}/end`, { endedOn: '2026-12-31' }, b.cookie)).json().error.code).toBe('employee_ended');
    expect((await b.run({ period: '2026-12', payDate: '2026-12-31' })).json().error.code).toBe('payroll_no_employees');
    expect((await b.hire({ name: 'X', taxId: '001-1391825-3', monthlySalaryMinor: '1' }).catch((e: Error) => e.message))).toContain('tax_id_check_digit');
  });

  it('AC-20.4, FR-215: a rule set that may not calculate refuses the run, by name', async () => {
    const b = await business();
    await b.hire({ name: 'Ana Pérez', monthlySalaryMinor: '8500000' });
    await t.db.execute(sql`insert into rule_incidents (rule_set_id, defect, opened_at) select id, 'Prueba: la tasa de SFS está en duda.', now() from rule_sets where domain = 'tss_contributions' and status = 'active'`);
    const refused = await b.run({});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'rule_set_contained', details: { domain: 'tss_contributions' } });
    // Past its review date, the refusal names the stale version.
    t.clock.advance(100 * 86_400_000);
    const stale = await t.app.get(RulesService).forCalculation('isr_salaried', '2027-02-20').catch((e: { getResponse: () => { error: { code: string; details: Record<string, unknown> } } }) => e.getResponse().error);
    expect(stale).toMatchObject({ code: 'rule_set_review_due', details: { version: 2, title: 'ISR de asalariados 2027 (Ley 30-26)' } });
  });

  it('is a business’s own, and only a business has payroll', async () => {
    const b = await business();
    const other = await signedIn('luis@example.com');
    expect((await request('GET', `/v1/spaces/${b.space}/employees`, undefined, other)).statusCode).toBe(403);
    const personal: string = (await request('GET', '/v1/auth/session', undefined, other)).json().activeSpaceId;
    expect((await request('GET', `/v1/spaces/${personal}/payroll-runs`, undefined, other)).statusCode).toBeGreaterThanOrEqual(400);
  });
});

// ---- US-098 ---------------------------------------------------------------------------------------

/** A corrected TSS version: everything as v1 but the employee's SFS rate, put in force so it supersedes v1. */
async function correctedTss(sfsEmployeeBp: number): Promise<string> {
  const v1 = (await t.app.inject({ method: 'GET', url: '/v1/rule-sets?domain=tss_contributions' })).json().ruleSets[0];
  const draft = await t.app.inject({
    method: 'POST',
    url: '/v1/internal/rule-sets',
    headers: internal,
    payload: { domain: 'tss_contributions', title: 'TSS corregida', effectiveFrom: v1.effectiveFrom, effectiveTo: null, values: { ...v1.values, sfsEmployeeBp }, limitations: 'Prueba.', reviewDueOn: '2027-05-01' },
  });
  const id = draft.json().ruleSet.id as string;
  for (const k of Object.keys(v1.values)) {
    await t.app.inject({ method: 'POST', url: `/v1/internal/rule-sets/${id}/sources`, headers: internal, payload: { factKey: k, fact: `Fuente de ${k}.`, authority: 'TSS', documentRef: 'Resolución', url: null, retrievedOn: '2026-11-14', confidence: 'official' } });
  }
  await t.app.inject({ method: 'POST', url: `/v1/internal/rule-sets/${id}/activate`, headers: internal });
  return id;
}

describe('US-098 an employee sees what produced their pay', () => {
  it('FR-211, AC-20.2: the version paid with, and — told apart — the version that applies today', async () => {
    const b = await business();
    await b.hire({ name: 'Ana Pérez', taxId: '00113918254', monthlySalaryMinor: '8500000' });
    const run = (await b.run({})).json().run;
    const slipId = run.payslips[0].id as string;
    const view = await request('GET', `/v1/spaces/${b.space}/payroll-payslips/${slipId}`, undefined, b.cookie);
    expect(view.statusCode).toBe(200);
    const p = view.json().payslip;
    expect(p).toMatchObject({
      employee: { name: 'Ana Pérez', taxId: '00113918254' },
      run: { period: '2026-11', part: 0, payDate: '2026-11-14' },
      monthlySalaryMinor: '8500000',
      figures: { netMinor: '7139944', employerCostMinor: '9706150' },
      paid: { tss: { version: 1, standing: 'current', signed: false }, isr: { version: 1 } },
      today: { status: 'same' },
      recomputations: [],
    });
    expect((await request('POST', `/v1/spaces/${b.space}/payroll-payslips/${slipId}/recompute`, undefined, b.cookie)).json().error.code).toBe('payslip_current');
  });

  it('FR-210, AC-20.1: after a rule change the payslip is worked out again as a linked record; the original never changes', async () => {
    const b = await business();
    await b.hire({ name: 'Ana Pérez', monthlySalaryMinor: '8500000' });
    const run = (await b.run({})).json().run;
    await b.act(run.id, 'finalise');
    const slipId = run.payslips[0].id as string;
    const v2 = await correctedTss(300);

    const before = (await request('GET', `/v1/spaces/${b.space}/payroll-payslips/${slipId}`, undefined, b.cookie)).json().payslip;
    expect(before.paid.tss).toMatchObject({ version: 1, standing: 'superseded' });
    expect(before.today).toMatchObject({ status: 'changed', tss: { id: v2, version: 2 }, isr: { version: 1 } });
    // SFS 3.00 % instead of 3.04 % of RD$85,000: RD$34.00 less taken off, and that changes the ISR base too.
    expect(before.today.difference.sfsEmployeeMinor).toBe('-3400');
    expect(BigInt(before.today.difference.netMinor)).toBeGreaterThan(0n);

    const res = await request('POST', `/v1/spaces/${b.space}/payroll-payslips/${slipId}/recompute`, undefined, b.cookie);
    expect(res.statusCode).toBe(200);
    const after = res.json().payslip;
    expect(after.recomputations).toHaveLength(1);
    expect(after.recomputations[0]).toMatchObject({ tss: { version: 2 }, difference: { sfsEmployeeMinor: '-3400' } });
    // The original is as it was paid, and stays so.
    expect(after.figures).toEqual(before.figures);
    expect(after.paid.tss.version).toBe(1);
    await expect(t.db.execute(sql`update payroll_recomputations set net_minor = 1 where payslip_id = ${slipId}`)).rejects.toThrow();
    // Asking again is the same record.
    expect((await request('POST', `/v1/spaces/${b.space}/payroll-payslips/${slipId}/recompute`, undefined, b.cookie)).json().payslip.recomputations).toHaveLength(1);
  });

  it('says when today’s rules may not calculate, and why; and is the business’s own', async () => {
    const b = await business();
    await b.hire({ name: 'Ana Pérez', monthlySalaryMinor: '8500000' });
    const slipId = (await b.run({})).json().run.payslips[0].id as string;
    await t.db.execute(sql`insert into rule_incidents (rule_set_id, defect, opened_at) select id, 'Prueba: la escala de ISR está en duda.', now() from rule_sets where domain = 'isr_salaried' and version = 1`);
    const p = (await request('GET', `/v1/spaces/${b.space}/payroll-payslips/${slipId}`, undefined, b.cookie)).json().payslip;
    expect(p.today).toMatchObject({ status: 'unavailable', code: 'rule_set_contained', details: { domain: 'isr_salaried' } });
    expect((await request('POST', `/v1/spaces/${b.space}/payroll-payslips/${slipId}/recompute`, undefined, b.cookie)).json().error.code).toBe('rule_set_contained');
    const other = await signedIn('luis@example.com');
    expect((await request('GET', `/v1/spaces/${b.space}/payroll-payslips/${slipId}`, undefined, other)).statusCode).toBe(403);
  });
});

// ---- US-099 ---------------------------------------------------------------------------------------

describe('US-099 employer cost separated from net pay', () => {
  it('FR-212: the year by month and by employee — net and cost never one figure — from posted runs only', async () => {
    const b = await business();
    await b.hire({ name: 'Ana Pérez', monthlySalaryMinor: '8500000' });
    await b.hire({ name: 'Luis Gómez', monthlySalaryMinor: '3000000' });
    for (const [period, payDate] of [['2026-10', '2026-10-30'], ['2026-11', '2026-11-14']] as const) {
      const run = (await b.run({ period, payDate })).json().run;
      expect((await b.act(run.id, 'finalise')).statusCode).toBe(200);
    }
    await b.run({ period: '2026-12', payDate: '2026-12-15' }); // a draft: not counted
    const res = await request('GET', `/v1/spaces/${b.space}/payroll-cost?year=2026`, undefined, b.cookie);
    expect(res.statusCode).toBe(200);
    const c = res.json().cost;
    expect(c.draftsLeftOut).toBe(1);
    // Ana: net 71,399.44, cost 97,061.50. Luis: SFS 912, AFP 861, no ISR → net 28,227.00; employer 4,257.00 → cost 34,257.00.
    const month = { grossMinor: '11500000', employeeDeductionsMinor: '1537356', netMinor: '9962644', employerContributionsMinor: '1631850', employerCostMinor: '13131850' };
    expect(c.months).toEqual([
      { period: '2026-10', runs: 1, ...month },
      { period: '2026-11', runs: 1, ...month },
    ]);
    expect(c.employees.map((e: { name: string; netMinor: string; employerCostMinor: string }) => [e.name, e.netMinor, e.employerCostMinor])).toEqual([
      ['Ana Pérez', '14279888', '19412300'],
      ['Luis Gómez', '5645400', '6851400'],
    ]);
    expect(c.totals).toMatchObject({ netMinor: '19925288', employerCostMinor: '26263700', isrMinor: '1715412', sfsEmployerMinor: String(2 * (602650 + 212700)) });
    // For every RD$100 that reaches employees, the business spends RD$131.81.
    expect(c.totals.costPerHundredNetMinor).toBe('13181');
    expect((await request('GET', `/v1/spaces/${b.space}/payroll-cost?year=2025`, undefined, b.cookie)).json().cost).toMatchObject({ months: [], employees: [], draftsLeftOut: 0, totals: { costPerHundredNetMinor: null } });
    expect((await request('GET', `/v1/spaces/${b.space}/payroll-cost`, undefined, b.cookie)).statusCode).toBe(400);
  });
});

describe('US-100 contribution confirmations tracked', () => {
  const TSS = String(258400 + 243950 + 602650 + 603500);
  async function posted() {
    const b = await business();
    await b.hire({ name: 'Ana Pérez', monthlySalaryMinor: '8500000' });
    const run = (await b.run({})).json().run;
    await b.act(run.id, 'finalise');
    const accounts = (await request('GET', `/v1/spaces/${b.space}/accounts`, undefined, b.cookie)).json().accounts as { id: string; templateKey: string | null }[];
    const bank = accounts.find((a) => a.templateKey === 'bank')!.id;
    const at = (what: string, body?: unknown, key?: string) => request(body === undefined ? 'GET' : 'POST', `/v1/spaces/${b.space}/payroll-contributions/2026-11${what}`, body, b.cookie, key ?? (what === '/confirm' ? freshKey() : undefined));
    return { ...b, bank, at };
  }

  it('FR-213: owed, then paid — and paid is labelled unconfirmed until the TSS confirms it', async () => {
    const b = await posted();
    const owed = (await request('GET', `/v1/spaces/${b.space}/payroll-contributions?year=2026`, undefined, b.cookie)).json().months[0];
    expect(owed).toMatchObject({ period: '2026-11', owedMinor: TSS, employeeShareMinor: String(258400 + 243950), employerShareMinor: String(602650 + 603500), status: 'owed', payment: null, confirmation: null, conflicts: [] });
    expect(owed.employees).toEqual([{ id: expect.any(String), name: 'Ana Pérez', employeeShareMinor: '502350', employerShareMinor: '1206150' }]);
    // FR-214: nothing about whom she is affiliated with — the platform was never told.
    expect(JSON.stringify(owed)).not.toMatch(/ars|afp[^_]|affiliat/i);

    const paid = await b.at('/pay', { accountId: b.bank, paidOn: '2026-11-13' });
    expect(paid.statusCode).toBe(200);
    expect(paid.json().month).toMatchObject({ status: 'unconfirmed', outstandingMinor: '0', payment: { amountMinor: TSS, paidOn: '2026-11-13', account: { id: b.bank } }, confirmation: null });
    expect(await b.balance('tss_payable')).toBe('0');
    expect(await b.balance('bank')).toBe(`-${TSS}`);

    const list = (await request('GET', `/v1/spaces/${b.space}/payroll-contributions?year=2026`, undefined, b.cookie)).json().months;
    expect(list.map((m: { period: string; status: string }) => [m.period, m.status])).toEqual([['2026-11', 'unconfirmed']]);
  });

  it('FR-218, AC-20.5, INV-24: confirmed twice — the second is recorded as a conflict, and the payable moves once', async () => {
    const b = await posted();
    // Not paid and no account given: nothing is assumed.
    expect((await b.at('/confirm', { reference: 'TSS-1', amountMinor: TSS, confirmedOn: '2026-11-14' })).json().error.code).toBe('contribution_not_paid');
    // The confirmation arrives first, naming the account it was paid from: the payment is recorded with it.
    const body = { reference: 'TSS-1', amountMinor: TSS, confirmedOn: '2026-11-14', accountId: b.bank };
    const first = await b.at('/confirm', body, 'confirm-once-0001');
    expect(first.json()).toMatchObject({ outcome: 'confirmed', month: { status: 'confirmed', payment: { amountMinor: TSS, paidOn: '2026-11-14' }, confirmation: { reference: 'TSS-1', differenceMinor: '0' }, conflicts: [] } });
    // The same request sent again is the same confirmation, not a second one.
    expect((await b.at('/confirm', body, 'confirm-once-0001')).json()).toMatchObject({ outcome: 'confirmed', month: { conflicts: [] } });
    const second = await b.at('/confirm', { reference: 'TSS-2', amountMinor: '100', confirmedOn: '2026-11-14', accountId: b.bank });
    expect(second.json()).toMatchObject({ outcome: 'conflict', month: { status: 'confirmed', confirmation: { reference: 'TSS-1' }, conflicts: [{ reference: 'TSS-2', amountMinor: '100' }] } });
    // Paying again is the payment already made.
    expect((await b.at('/pay', { accountId: b.bank, paidOn: '2026-11-14' })).json().month.payment.amountMinor).toBe(TSS);
    expect(await b.balance('tss_payable')).toBe('0');
    expect(await b.balance('bank')).toBe(`-${TSS}`);
    // INV-24 holds in the database, and the records are kept as made.
    const { id } = ((await t.db.execute(sql`select id from payroll_contributions where space_id = ${b.space}`)).rows as { id: string }[])[0]!;
    await expect(t.db.execute(sql`insert into contribution_confirmations (space_id, contribution_id, reference, amount_minor, confirmed_on, outcome, idempotency_key, actor_user_id, created_at) select space_id, contribution_id, 'X', 1, confirmed_on, 'confirmed', 'raw-key-0001', actor_user_id, now() from contribution_confirmations limit 1`)).rejects.toThrow();
    await expect(t.db.execute(sql`update payroll_contributions set amount_minor = 1 where id = ${id}`)).rejects.toThrow();
    await expect(t.db.execute(sql`delete from contribution_confirmations where contribution_id = ${id}`)).rejects.toThrow();
  });

  it('a confirmed amount that differs from the payment is shown, not corrected; nothing owed is not paid', async () => {
    const b = await posted();
    await b.at('/pay', { accountId: b.bank, paidOn: '2026-11-14' });
    const res = await b.at('/confirm', { reference: 'TSS-9', amountMinor: String(Number(TSS) - 500), confirmedOn: '2026-11-14' });
    expect(res.json().month.confirmation.differenceMinor).toBe('-500');
    expect((await request('POST', `/v1/spaces/${b.space}/payroll-contributions/2026-10/pay`, { accountId: b.bank, paidOn: '2026-11-14' }, b.cookie)).json().error.code).toBe('contribution_nothing_owed');
    expect((await b.at('/pay', { accountId: b.bank, paidOn: '2026-12-01' })).statusCode).toBe(200); // already paid: the payment stands
    expect((await request('POST', `/v1/spaces/${b.space}/payroll-contributions/2026-13/pay`, { accountId: b.bank, paidOn: '2026-11-14' }, b.cookie)).statusCode).toBe(400);
    const other = await signedIn('otro@example.com');
    expect((await request('GET', `/v1/spaces/${b.space}/payroll-contributions?year=2026`, undefined, other)).statusCode).toBe(403);
  });
});
