import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { TaxEstimateService } from '../src/tax-profile/tax-estimate.service';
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
const freshKey = () => `estimate-test-${++keys}-0000`;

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

async function business() {
  const cookie = await signedIn('dona@example.com');
  const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id;
  const accounts = (await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[];
  const ids = Object.fromEntries(accounts.filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const profile = async (itbis: 'yes' | 'no' = 'yes') => {
    const d = (await request('POST', `/v1/spaces/${space}/tax-determinations`, { legal_form: 'company', regime: 'ordinary', itbis }, cookie, freshKey())).json().determination;
    await request('POST', `/v1/spaces/${space}/tax-profile`, { determinationId: d.id, taxId: '131234569', effectiveFrom: '2026-01-01' }, cookie);
  };
  const sell = async (soldOn: string, lines: Record<string, unknown>[], moneyAccountId = ids.cash_register) => {
    const res = await request('POST', `/v1/spaces/${space}/sales`, { kind: 'cash', moneyAccountId, soldOn, lines }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().sale;
  };
  const supplier = (await request('POST', `/v1/spaces/${space}/suppliers`, { name: 'Distribuidora Corripio', paymentTermsDays: 30 }, cookie, freshKey())).json().supplier;
  const bill = async (billedOn: string, amountMinor: string) => {
    const res = await request('POST', `/v1/spaces/${space}/bills`, { supplierId: supplier.id, billedOn, lines: [{ description: 'Mercancía', amountMinor, expenseAccountId: ids.cost_of_sales, itbis: 'general' }] }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json().bill;
  };
  const estimate = (period: string) => request('GET', `/v1/spaces/${space}/tax-estimates/it1?period=${period}`, undefined, cookie);
  return { cookie, space, ids, profile, sell, bill, estimate };
}

// The test clock reads 2026-11-14.
describe('US-089 an estimate I can take apart', () => {
  it('FR-182, AC-17.1: base, rate, result, confidence, next action and basis — each visible on its own', async () => {
    const b = await business();
    await b.profile();
    await b.sell('2026-10-05', [
      { description: 'Cemento', quantity: '10', unitPriceMinor: '100000', itbis: 'general' }, // 1,000,000 → 180,000
      { description: 'Yogur', quantity: '3', unitPriceMinor: '10050', itbis: 'reduced' }, // 30,150 → 4,824
      { description: 'Arroz', quantity: '1', unitPriceMinor: '50000', itbis: 'exempt' },
    ]);
    await b.sell('2026-11-02', [{ description: 'Fuera del mes', quantity: '1', unitPriceMinor: '100000', itbis: 'general' }]);
    await b.bill('2026-10-08', '500000'); // 90,000 paid
    const res = await b.estimate('2026-10');
    expect(res.statusCode).toBe(200);
    const e = res.json().estimate;
    expect(e).toMatchObject({ kind: 'estimate', obligation: 'it1', period: '2026-10' });
    expect(e.base).toMatchObject({
      charged: [
        { rate: 'general', rateBp: 1800, netMinor: '1000000', itbisMinor: '180000', documents: 1 },
        { rate: 'reduced', rateBp: 1600, netMinor: '30150', itbisMinor: '4824', documents: 1 },
      ],
      paid: [{ rate: 'general', rateBp: 1800, netMinor: '500000', itbisMinor: '90000', documents: 1 }],
      sales: 1,
      bills: 1,
    });
    expect(e.rate).toMatchObject({ generalBp: 1800, reducedBp: 1600, ruleSet: { version: 1, standing: 'current', signed: false } });
    expect(e.result).toEqual({ chargedMinor: '184824', paidMinor: '90000', differenceMinor: '94824', direction: 'to_declare', complete: false });
    // FR-184: the bill has no document attached, so confidence is reduced and the reason named.
    expect(e.confidence).toEqual({ level: 'medium', reasons: [{ code: 'bills_without_document', count: 1 }] });
    expect(e.nextAction).toEqual({ code: 'attach_documents', dueOn: '2026-11-20' });
    expect(e.basis).toMatchObject({ profile: { category: 'company_ordinary', taxId: '131234569' }, itbis: { version: 1 }, deadlines: { version: 1 } });
    // FR-186: nothing on it reads as a payable, an invoice or a filing.
    expect(JSON.stringify(e)).not.toMatch(/payable|invoice|filed|pagar/i);
  });

  it('AC-17.2: an unreconciled bank account reduces confidence and names it; reconciled and documented, it is complete', async () => {
    const b = await business();
    await b.profile();
    await b.sell('2026-10-05', [{ description: 'Cemento', quantity: '1', unitPriceMinor: '100000', itbis: 'general' }], b.ids.bank);
    const bill = await b.bill('2026-10-08', '100000');
    const first = (await b.estimate('2026-10')).json().estimate;
    expect(first.confidence.level).toBe('low');
    expect(first.confidence.reasons[0]).toEqual({ code: 'unreconciled', accounts: [{ id: b.ids.bank, name: null, templateKey: 'bank' }] });
    expect(first.nextAction.code).toBe('reconcile');
    expect(first.result.complete).toBe(false);

    // The bank is reconciled through the end of October and the bill's document is attached.
    const [user] = (await t.db.execute(sql`select id from users where email = 'dona@example.com'`)).rows as { id: string }[];
    await t.db.execute(sql`insert into reconciliations (space_id, account_id, period_start, period_end, statement_closing_minor, computed_minor, variance_minor, state, checked_at, actor_user_id, idempotency_key)
      values (${b.space}, ${b.ids.bank}, '2026-10-01', '2026-10-31', 118000, 118000, 0, 'balanced', now(), ${user!.id}, 'reconcile-test-0001')`);
    const { entry_id } = ((await t.db.execute(sql`select entry_id from supplier_bills where id = ${bill.id}`)).rows as { entry_id: string }[])[0]!;
    await t.db.execute(sql`insert into attachments (space_id, target_kind, entry_id, actor_user_id) values (${b.space}, 'entry', ${entry_id}, ${user!.id})`);
    const second = (await b.estimate('2026-10')).json().estimate;
    expect(second.confidence).toEqual({ level: 'high', reasons: [] });
    expect(second.result).toMatchObject({ differenceMinor: '0', direction: 'nil', complete: true });
    expect(second.nextAction).toEqual({ code: 'file', dueOn: '2026-11-20' });
  });

  it('more paid than charged is a balance in your favour; an imported entry is a reason too', async () => {
    const b = await business();
    await b.profile();
    await b.bill('2026-09-08', '200000');
    // An entry written by an import, balanced, in the same month.
    await t.db.transaction(async (tx) => {
      const { id } = (
        (
          await tx.execute(sql`insert into journal_entries (space_id, entry_date, description, currency, source, idempotency_key, request_hash, actor_user_id, created_at)
            select ${b.space}, '2026-09-10', 'Fila importada', 'DOP', 'import', 'import-test-0001', 'x', id, now() from users where email = 'dona@example.com' returning id`)
        ).rows as { id: string }[]
      )[0]!;
      await tx.execute(sql`insert into journal_lines (entry_id, line_no, account_id, direction, amount_minor) values (${id}, 1, ${b.ids.cash_register}, 'debit', 5000), (${id}, 2, ${b.ids.sales}, 'credit', 5000)`);
    });
    const e = (await b.estimate('2026-09')).json().estimate;
    expect(e.result).toMatchObject({ chargedMinor: '0', paidMinor: '36000', differenceMinor: '-36000', direction: 'in_favour' });
    expect(e.confidence.reasons).toContainEqual({ code: 'imported_entries', count: 1 });
  });

  it('AC-17.5, US-086: refused without a confirmed profile, when not registered for ITBIS, or when the rule set is past its review — naming it', async () => {
    const b = await business();
    expect((await b.estimate('2026-10')).json().error.code).toBe('tax_profile_unconfirmed');
    const other = await business2();
    await other.profile('no');
    expect((await other.estimate('2026-10')).json().error.code).toBe('itbis_not_registered');
    await b.profile();
    expect((await b.estimate('2026-13')).statusCode).toBe(400);
    // Past the ITBIS set's review date (15 February 2027), the estimate is refused and the stale version named.
    const { id: userId } = ((await t.db.execute(sql`select id from users where email = 'dona@example.com'`)).rows as { id: string }[])[0]!;
    t.clock.advance(100 * 86_400_000);
    const stale = await t.app
      .get(TaxEstimateService)
      .itbis(userId, b.space, '2027-01')
      .catch((e: { getResponse: () => { error: { code: string; details: Record<string, unknown> } } }) => e.getResponse().error);
    expect(stale).toMatchObject({ code: 'rule_set_review_due', details: { version: 1, title: 'Tasas de ITBIS' } });
  });
});

async function business2() {
  const cookie = await signedIn('luis@example.com');
  const space: string = (await request('POST', '/v1/spaces', { kind: 'business', name: 'Ferretería Luis' }, cookie)).json().space.id;
  return {
    profile: async (itbis: 'yes' | 'no') => {
      const d = (await request('POST', `/v1/spaces/${space}/tax-determinations`, { legal_form: 'company', regime: 'ordinary', itbis }, cookie, freshKey())).json().determination;
      await request('POST', `/v1/spaces/${space}/tax-profile`, { determinationId: d.id, taxId: '131234569', effectiveFrom: '2026-01-01' }, cookie);
    },
    estimate: (period: string) => request('GET', `/v1/spaces/${space}/tax-estimates/it1?period=${period}`, undefined, cookie),
  };
}

describe('US-090 the entries that produced each line', () => {
  it('FR-183, AC-17.1: every base line names and links each sale and bill behind it, with its entry', async () => {
    const b = await business();
    await b.profile();
    const s1 = await b.sell('2026-10-03', [{ description: 'Cemento', quantity: '1', unitPriceMinor: '100000', itbis: 'general' }]);
    const s2 = await b.sell('2026-10-09', [
      { description: 'Varilla', quantity: '2', unitPriceMinor: '50000', itbis: 'general' },
      { description: 'Yogur', quantity: '1', unitPriceMinor: '10000', itbis: 'reduced' },
    ]);
    const bill = await b.bill('2026-10-08', '300000');
    const e = (await b.estimate('2026-10')).json().estimate;
    const general = e.base.charged.find((l: { rate: string }) => l.rate === 'general');
    expect(general).toMatchObject({ netMinor: '200000', itbisMinor: '36000', documents: 2 });
    expect(general.items).toEqual([
      { kind: 'sale', id: s1.id, reference: s1.reference, date: '2026-10-03', entryId: s1.entryId ?? expect.any(String), netMinor: '100000', itbisMinor: '18000' },
      { kind: 'sale', id: s2.id, reference: s2.reference, date: '2026-10-09', entryId: expect.any(String), netMinor: '100000', itbisMinor: '18000' },
    ]);
    expect(e.base.charged.find((l: { rate: string }) => l.rate === 'reduced').items).toEqual([expect.objectContaining({ id: s2.id, netMinor: '10000', itbisMinor: '1600' })]);
    expect(e.base.paid[0].items).toEqual([expect.objectContaining({ kind: 'bill', id: bill.id, date: '2026-10-08', itbisMinor: '54000' })]);
    // Each item's entry is a real posted entry of the business.
    for (const item of [...general.items, ...e.base.paid[0].items]) {
      expect((await request('GET', `/v1/spaces/${b.space}/entries/${item.entryId}`, undefined, b.cookie)).statusCode).toBe(200);
    }
  });

  it('FR-187: the change since the previous month is in the same components and attributed to activity', async () => {
    const b = await business();
    await b.profile();
    await b.sell('2026-09-10', [{ description: 'Cemento', quantity: '1', unitPriceMinor: '100000', itbis: 'general' }]);
    await b.sell('2026-10-10', [{ description: 'Cemento', quantity: '3', unitPriceMinor: '100000', itbis: 'general' }]);
    const e = (await b.estimate('2026-10')).json().estimate;
    expect(e.change).toEqual({
      previousPeriod: '2026-09',
      base: { chargedNetDeltaMinor: '200000', paidNetDeltaMinor: '0' },
      rate: { changed: false, previous: { version: 1, generalBp: 1800, reducedBp: 1600 } },
      result: { previousDifferenceMinor: '18000', deltaMinor: '36000' },
      cause: 'activity',
    });
    // A quiet month against a quiet month: nothing moved.
    expect((await b.estimate('2026-08')).json().estimate.change.cause).toBe('none');
  });

  it('FR-188: marked done outside UFE, the calendar says it is the taxpayer’s own report', async () => {
    const b = await business();
    await b.profile();
    const mark = (body: Record<string, unknown>) => request('POST', `/v1/spaces/${b.space}/tax-calendar/completions`, body, b.cookie);
    const res = await mark({ obligation: 'it1', period: '2026-09', completedOn: '2026-10-19', note: 'Presentado en la Oficina Virtual' });
    expect(res.statusCode).toBe(200);
    expect(res.json().completion).toMatchObject({ completedOn: '2026-10-19', note: 'Presentado en la Oficina Virtual', reportedBy: 'user' });
    // Marking it again is the same report.
    expect((await mark({ obligation: 'it1', period: '2026-09', completedOn: '2026-10-20' })).json().completion.completedOn).toBe('2026-10-19');
    const c = (await request('GET', `/v1/spaces/${b.space}/tax-calendar?year=2026`, undefined, b.cookie)).json().calendar;
    const it1 = (period: string) => c.entries.find((x: { obligation: string; period: { label: string } }) => x.obligation === 'it1' && x.period.label === period);
    expect(it1('2026-09').completion).toMatchObject({ completedOn: '2026-10-19', reportedBy: 'user' });
    expect(it1('2026-08').completion).toBeNull();
    expect((await mark({ obligation: 'it1', period: '2026', completedOn: '2026-10-19' })).statusCode).toBe(400);
    expect((await mark({ obligation: 'ir1', period: '2025', completedOn: '2026-12-01' })).json().error.code).toBe('date_in_future');
    await expect(t.db.execute(sql`update obligation_completions set completed_on = '2026-10-01' where space_id = ${b.space}`)).rejects.toThrow();
  });
});
