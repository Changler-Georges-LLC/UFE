import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { journalEntries, payslipDeductions, payslips } from '../src/db/schema';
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
const freshKey = () => `payslip-test-${++keys}-0000`;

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
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

async function setup(email = 'maria@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const read = async () =>
    (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as {
      id: string;
      templateKey: string;
      balanceMinor: string;
    }[];
  const ids = Object.fromEntries((await read()).map((a) => [a.templateKey, a.id]));
  const balances = async () => Object.fromEntries((await read()).map((a) => [a.templateKey, a.balanceMinor]));
  return { cookie, space, ids, balances };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** AC-04.1's payslip: RD$85,000 gross, RD$6,000 deducted (SFS, AFP and ISR). */
const ac041 = (s: Setup, overrides: Record<string, unknown> = {}) => ({
  employer: 'Banco Popular Dominicano',
  payDate: '2026-11-14',
  grossMinor: '8500000',
  deductions: [
    { type: 'health', name: 'SFS', amountMinor: '258400' },
    { type: 'pension', name: 'AFP', amountMinor: '243950' },
    { type: 'income_tax', name: 'ISR', amountMinor: '97650' },
  ],
  depositAccountId: s.ids.bank,
  ...overrides,
});

const record = (s: Setup, body: unknown, key = freshKey(), cookie = s.cookie) =>
  request('POST', `/v1/spaces/${s.space}/payslips`, body, cookie, key);

describe('US-017 a salary with gross, deductions and net', () => {
  it('AC-04.1: RD$85,000 gross less RD$6,000 of deductions is RD$79,000 net, all three visible', async () => {
    const s = await setup();
    const res = await record(s, ac041(s));
    expect(res.statusCode).toBe(201);
    const p = res.json().payslip;
    expect(p).toMatchObject({
      employer: 'Banco Popular Dominicano',
      payDate: '2026-11-14',
      reliability: 'received',
      grossMinor: '8500000',
      deductionsMinor: '600000',
      netMinor: '7900000',
      categoryAccountId: s.ids.salary,
      depositAccountId: s.ids.bank,
      reversalEntryId: null,
    });
    expect(p.deductions).toEqual([
      { lineNo: 1, type: 'health', name: 'SFS', amountMinor: '258400' },
      { lineNo: 2, type: 'pension', name: 'AFP', amountMinor: '243950' },
      { lineNo: 3, type: 'income_tax', name: 'ISR', amountMinor: '97650' },
    ]);

    const again = (await request('GET', `/v1/spaces/${s.space}/payslips/${p.id}`, undefined, s.cookie)).json().payslip;
    expect(again).toEqual(p);
  });

  it('posts one balanced entry: net to the bank, each deduction to its account, gross to salary', async () => {
    const s = await setup();
    const p = (await record(s, ac041(s))).json().payslip;
    const b = await s.balances();
    expect(b.bank).toBe('7900000');
    expect(b.salary).toBe('8500000');
    expect(b.health_contribution).toBe('258400');
    expect(b.pension_contribution).toBe('243950');
    expect(b.income_tax).toBe('97650');
    expect(b.other_deductions).toBe('0');

    const entry = (await request('GET', `/v1/spaces/${s.space}/entries/${p.entryId}`, undefined, s.cookie)).json().entry;
    expect(entry.date).toBe('2026-11-14');
    expect(entry.description).toBe('Nómina · Banco Popular Dominicano');
    expect(entry.lines).toEqual([
      { lineNo: 1, accountId: s.ids.bank, direction: 'debit', amountMinor: '7900000' },
      { lineNo: 2, accountId: s.ids.health_contribution, direction: 'debit', amountMinor: '258400' },
      { lineNo: 3, accountId: s.ids.pension_contribution, direction: 'debit', amountMinor: '243950' },
      { lineNo: 4, accountId: s.ids.income_tax, direction: 'debit', amountMinor: '97650' },
      { lineNo: 5, accountId: s.ids.salary, direction: 'credit', amountMinor: '8500000' },
    ]);
  });

  it('only the net reaches available money; the tax never did', async () => {
    const s = await setup();
    await record(s, ac041(s));
    const money = (await request('GET', `/v1/spaces/${s.space}/available-money?horizon=month`, undefined, s.cookie)).json();
    expect(money.totalMinor).toBe('7900000');
  });

  it('a payslip with no deductions nets to its gross', async () => {
    const s = await setup();
    const p = (await record(s, ac041(s, { deductions: [] }))).json().payslip;
    expect(p.netMinor).toBe('8500000');
    expect(p.deductionsMinor).toBe('0');
    expect(p.deductions).toEqual([]);
  });

  it('two deductions of one type stay two named lines', async () => {
    const s = await setup();
    const p = (
      await record(
        s,
        ac041(s, {
          deductions: [
            { type: 'other', name: 'Cooperativa', amountMinor: '100000' },
            { type: 'other', name: 'Seguro complementario', amountMinor: '50000' },
          ],
        }),
      )
    ).json().payslip;
    expect(p.deductions.map((d: { name: string }) => d.name)).toEqual(['Cooperativa', 'Seguro complementario']);
    expect((await s.balances()).other_deductions).toBe('150000');
  });

  it('can credit another income account the person picks', async () => {
    const s = await setup();
    const p = (await record(s, ac041(s, { categoryAccountId: s.ids.other_income }))).json().payslip;
    expect(p.categoryAccountId).toBe(s.ids.other_income);
    expect((await s.balances()).other_income).toBe('8500000');
  });
});

describe('a payslip that cannot be right is refused', () => {
  it('deductions that leave nothing to receive', async () => {
    const s = await setup();
    for (const amount of ['8500000', '9000000']) {
      const res = await record(s, ac041(s, { deductions: [{ type: 'income_tax', name: 'ISR', amountMinor: amount }] }));
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('deductions_exceed_gross');
    }
    expect(await t.db.select().from(payslips)).toHaveLength(0);
    expect(await t.db.select().from(journalEntries)).toHaveLength(0);
  });

  it('net into a card, savings into an expense, or salary to an expense account', async () => {
    const s = await setup();
    const card = await record(s, ac041(s, { depositAccountId: s.ids.credit_card }));
    expect(card.json().error.code).toBe('account_not_money');
    const food = await record(s, ac041(s, { depositAccountId: s.ids.food }));
    expect(food.json().error.code).toBe('account_not_money');
    const category = await record(s, ac041(s, { categoryAccountId: s.ids.food }));
    expect(category.json().error.code).toBe('account_not_income');
    const group = await record(s, ac041(s, { categoryAccountId: s.ids.group_income }));
    expect(group.json().error.code).toBe('account_not_postable');
  });

  it('an account from someone else’s space looks like no account at all', async () => {
    const s = await setup();
    const other = await setup('pedro@example.com');
    const res = await record(s, ac041(s, { depositAccountId: other.ids.bank }));
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('account_not_found');
  });

  it('missing employer, bad amounts, unknown deduction type', async () => {
    const s = await setup();
    for (const body of [
      ac041(s, { employer: '  ' }),
      ac041(s, { grossMinor: '85000.00' }),
      ac041(s, { grossMinor: '0' }),
      ac041(s, { deductions: [{ type: 'tithe', name: 'Diezmo', amountMinor: '100' }] }),
      ac041(s, { deductions: [{ type: 'other', name: '', amountMinor: '100' }] }),
      ac041(s, { payDate: '14/11/2026' }),
    ]) {
      const res = await record(s, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json().error.code).toBe('validation_failed');
    }
  });

  it('a salary belongs in the personal space, not a household or business', async () => {
    const s = await setup();
    const casa = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, s.cookie)).json().space.id;
    const bank = (
      (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, s.cookie)).json().accounts as {
        id: string;
        templateKey: string;
      }[]
    ).find((a) => a.templateKey === 'household_bank')!.id;
    const res = await request('POST', `/v1/spaces/${casa}/payslips`, ac041(s, { depositAccountId: bank }), s.cookie, freshKey());
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('payslip_personal_only');
  });

  it('nobody outside the space can record or read', async () => {
    const s = await setup();
    const p = (await record(s, ac041(s))).json().payslip;
    const outsider = await signedIn('pedro@example.com');
    expect((await record(s, ac041(s), freshKey(), outsider)).statusCode).toBe(403);
    expect((await request('GET', `/v1/spaces/${s.space}/payslips`, undefined, outsider)).statusCode).toBe(403);
    expect((await request('GET', `/v1/spaces/${s.space}/payslips/${p.id}`, undefined, outsider)).statusCode).toBe(403);
  });

  it('needs an idempotency key', async () => {
    const s = await setup();
    const res = await request('POST', `/v1/spaces/${s.space}/payslips`, ac041(s), s.cookie);
    expect(res.json().error.code).toBe('idempotency_key_required');
  });
});

describe('retries and corrections', () => {
  it('the same key and body replay the payslip; a different body is refused', async () => {
    const s = await setup();
    const key = freshKey();
    const first = (await record(s, ac041(s), key)).json().payslip;
    const replay = await record(s, ac041(s), key);
    expect(replay.statusCode).toBe(201);
    expect(replay.json().payslip).toEqual(first);
    const changed = await record(s, ac041(s, { grossMinor: '9000000' }), key);
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error.code).toBe('idempotency_key_reused');
    expect(await t.db.select().from(payslips)).toHaveLength(1);
    expect((await s.balances()).bank).toBe('7900000');
  });

  it('a wrong payslip is corrected by reversing its entry; it then stops counting', async () => {
    const s = await setup();
    const p = (await record(s, ac041(s))).json().payslip;
    const rev = await request(
      'POST',
      `/v1/spaces/${s.space}/entries/${p.entryId}/reversal`,
      { reason: 'wrong_amount' },
      s.cookie,
      freshKey(),
    );
    expect(rev.statusCode).toBe(201);
    const after = (await request('GET', `/v1/spaces/${s.space}/payslips/${p.id}`, undefined, s.cookie)).json().payslip;
    expect(after.reversalEntryId).toBe(rev.json().entry.id);
    const b = await s.balances();
    expect([b.bank, b.salary, b.income_tax]).toEqual(['0', '0', '0']);
    const year = (await request('GET', `/v1/spaces/${s.space}/payslips?year=2026`, undefined, s.cookie)).json();
    expect(year.payslips).toHaveLength(1);
    expect(year.totals.count).toBe(0);
    expect(year.totals.grossMinor).toBe('0');
  });
});

describe('the year of payslips (FR-039: the start of a tax view)', () => {
  it('adds up gross, deductions by type and net, newest first, for the asked year', async () => {
    const s = await setup();
    await record(s, ac041(s, { payDate: '2026-10-30' }));
    await record(s, ac041(s));
    await record(s, ac041(s, { payDate: '2025-12-30' }));
    const year = (await request('GET', `/v1/spaces/${s.space}/payslips`, undefined, s.cookie)).json();
    expect(year.year).toBe(2026);
    expect(year.payslips.map((p: { payDate: string }) => p.payDate)).toEqual(['2026-11-14', '2026-10-30']);
    expect(year.totals).toEqual({
      count: 2,
      grossMinor: '17000000',
      deductionsMinor: '1200000',
      netMinor: '15800000',
      byType: { income_tax: '195300', health: '516800', pension: '487900', other: '0' },
      salaryGrossMinor: '17000000',
      christmasGrossMinor: '0',
    });
    const last = (await request('GET', `/v1/spaces/${s.space}/payslips?year=2025`, undefined, s.cookie)).json();
    expect(last.payslips).toHaveLength(1);
    expect(last.totals.count).toBe(1);
    const bad = await request('GET', `/v1/spaces/${s.space}/payslips?year=dos-mil`, undefined, s.cookie);
    expect(bad.statusCode).toBe(400);
  });
});

describe('the database keeps the three figures linked (FR-038)', () => {
  it('every new personal chart has the four deduction accounts', async () => {
    const s = await setup();
    for (const key of ['income_tax', 'health_contribution', 'pension_contribution', 'other_deductions']) {
      expect(s.ids[key], key).toBeDefined();
    }
  });

  it('a recorded payslip cannot be changed', async () => {
    const s = await setup();
    await record(s, ac041(s));
    const err = await t.db
      .execute(sql`update payslips set net_minor = 1`)
      .then(
        () => null,
        (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
      );
    expect(err).toBe('UF002');
  });

  it('refuses deduction lines that do not add up to the payslip, at commit', async () => {
    const s = await setup();
    const p = (await record(s, ac041(s, { deductions: [{ type: 'income_tax', name: 'ISR', amountMinor: '100' }] }))).json().payslip;
    const [row] = await t.db.select().from(payslips).where(eq(payslips.id, p.id));
    const [entry] = await t.db.select().from(journalEntries).where(eq(journalEntries.id, row!.entryId));
    const err = await t.db
      .transaction(async (tx) => {
        const [e2] = await tx
          .insert(journalEntries)
          .values({ ...entry!, id: undefined, idempotencyKey: 'copy-entry-0000' })
          .returning();
        await tx.execute(
          sql`insert into journal_lines (entry_id, line_no, account_id, direction, amount_minor)
              select ${e2!.id}, line_no, account_id, direction, amount_minor from journal_lines where entry_id = ${row!.entryId}`,
        );
        const [copy] = await tx
          .insert(payslips)
          .values({ ...row!, id: undefined, idempotencyKey: 'copy-0001', entryId: e2!.id })
          .returning();
        await tx.insert(payslipDeductions).values({ payslipId: copy!.id, lineNo: 1, type: 'income_tax', name: 'ISR', amountMinor: 99n });
      })
      .then(
        () => null,
        (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
      );
    expect(err).toBe('UF008');
    expect(await t.db.select().from(payslips)).toHaveLength(1);
  });
});

// ---- What a payslip usually takes off, from the rule sets ----------------------------------------

describe('suggested deductions', () => {
  const suggest = (s: { cookie: string; space: string }, q: string) => request('GET', `/v1/spaces/${s.space}/payslips/suggestion?${q}`, undefined, s.cookie);

  it('SFS, AFP and ISR on a monthly salary, from the rule sets in force, labelled unsigned', async () => {
    const s = await setup();
    const res = await suggest(s, 'grossMinor=8500000&payDate=2026-11-10');
    expect(res.statusCode).toBe(200);
    const g = res.json().suggestion;
    // RD$85,000: SFS 3.04 % = 2,584.00; AFP 2.87 % = 2,439.50; ISR on (85,000 − 5,023.50) × 12 at 25 % over RD$867,123.
    expect(g).toMatchObject({ frequency: 'monthly', monthlyGrossMinor: '8500000', isrExempt: false });
    expect(g.deductions).toEqual([
      { type: 'health', amountMinor: '258400' },
      { type: 'pension', amountMinor: '243950' },
      { type: 'income_tax', amountMinor: '857706' },
    ]);
    expect(g.ruleSets.map((r: { domain: string; signed: boolean }) => [r.domain, r.signed])).toEqual([
      ['tss_contributions', false],
      ['isr_salaried', false],
    ]);
  });

  it('a quincena carries half of the month; below the exempt amount no ISR is withheld', async () => {
    const s = await setup();
    const half = (await suggest(s, 'grossMinor=4250000&payDate=2026-11-15&frequency=twice_monthly')).json().suggestion;
    expect(half.monthlyGrossMinor).toBe('8500000');
    expect(half.deductions.map((d: { amountMinor: string }) => d.amountMinor)).toEqual(['129200', '121975', '428853']);
    const low = (await suggest(s, 'grossMinor=3000000&payDate=2026-11-10')).json().suggestion;
    expect(low.isrExempt).toBe(true);
    expect(low.deductions.map((d: { type: string }) => d.type)).toEqual(['health', 'pension']);
    // 2027 uses the 2027 scale (Ley 30-26): the same salary pays less ISR.
    const next = (await suggest(s, 'grossMinor=8500000&payDate=2027-01-15')).json().suggestion;
    expect(BigInt(next.deductions.find((d: { type: string }) => d.type === 'income_tax').amountMinor)).toBeLessThan(857706n);
  });

  it('refuses what it cannot work out, and is the space’s own', async () => {
    const s = await setup();
    // TSS rates are on file from February 2026 only.
    expect((await suggest(s, 'grossMinor=8500000&payDate=2026-01-15')).json().error.code).toBe('rule_set_missing');
    expect((await suggest(s, 'grossMinor=0&payDate=2026-11-10')).statusCode).toBe(400);
    expect((await suggest(s, 'grossMinor=8500000&payDate=2026-11-10&frequency=weekly')).statusCode).toBe(400);
    const other = await setup('luis@example.com');
    expect((await request('GET', `/v1/spaces/${s.space}/payslips/suggestion?grossMinor=8500000&payDate=2026-11-10`, undefined, other.cookie)).statusCode).toBe(403);
  });
});

// ---- Quick win: the Regalía pascual -------------------------------------------------------------

describe('the Regalía', () => {
  let n = 0;
  const slip = (s: Setup, body: Record<string, unknown>) =>
    request('POST', `/v1/spaces/${s.space}/payslips`, { employer: 'Banco Ejemplo', depositAccountId: s.ids.bank, deductions: [], ...body }, s.cookie, `regalia-${++n}-key`);

  it('is a payslip of its own kind, credited to its own account and kept out of the year’s taxable salary', async () => {
    const s = await setup();
    for (const month of ['09', '10', '11']) expect((await slip(s, { payDate: `2026-${month}-10`, grossMinor: '6000000' })).statusCode).toBe(201);
    const reg = await slip(s, { payDate: '2026-11-14', grossMinor: '1500000', kind: 'christmas_salary' });
    expect(reg.statusCode).toBe(201);
    expect(reg.json().payslip).toMatchObject({ kind: 'christmas_salary', categoryAccountId: s.ids.christmas_salary, netMinor: '1500000' });
    const balances = await s.balances();
    expect(balances.christmas_salary).toBe('1500000');
    expect(balances.salary).toBe('18000000');
    const year = (await request('GET', `/v1/spaces/${s.space}/payslips?year=2026`, undefined, s.cookie)).json();
    expect(year.totals).toMatchObject({ grossMinor: '19500000', salaryGrossMinor: '18000000', christmasGrossMinor: '1500000' });
    expect((await slip(s, { payDate: '2026-11-14', grossMinor: '100', kind: 'bonus' })).statusCode).toBe(400);
  });

  it('is estimated at a twelfth of the salary recorded, due by 20 December, with its ISR exemption from the rule set', async () => {
    const s = await setup();
    for (const month of ['01', '02', '03']) await slip(s, { payDate: `2026-${month}-25`, grossMinor: '5000001' });
    await slip(s, { payDate: '2026-11-14', grossMinor: '500000', kind: 'christmas_salary' });
    const est = (await request('GET', `/v1/spaces/${s.space}/payslips/christmas?year=2026`, undefined, s.cookie)).json().christmas;
    // 150,000.03 / 12 = 12,500.0025 → 12,500.00
    expect(est).toMatchObject({ year: 2026, earnedMinor: '15000003', estimateMinor: '1250000', receivedMinor: '500000', payBy: '2026-12-20', isrExemptCapMinimumWages: 5 });
    expect(est.ruleSet.signed).toBe(false);
    // From 2027 (Ley 30-26) the whole of it is free of ISR.
    expect((await request('GET', `/v1/spaces/${s.space}/payslips/christmas?year=2027`, undefined, s.cookie)).json().christmas).toMatchObject({ earnedMinor: '0', isrExemptCapMinimumWages: null });
    expect((await request('GET', `/v1/spaces/${s.space}/payslips/christmas`, undefined, s.cookie)).statusCode).toBe(400);
  });
});
