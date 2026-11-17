import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { RulesService } from '../src/rules/rules.service';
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
