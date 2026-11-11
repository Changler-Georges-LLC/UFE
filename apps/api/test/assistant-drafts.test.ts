import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeAssistantModel, AssistantModel } from '../src/assistant/model';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { typedAmountToMinor } from '../src/assistant/drafts.service';
import type { ModelRequest } from '../src/assistant/model';
import { sql } from 'drizzle-orm';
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
const freshKey = () => `drafts-test-${++keys}-0000`;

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






type Draft = { id: string; isDraft: boolean; status: string; confidence: string; proposal: { payee: string | null; spentOn: string; amountMinor: string; paymentAccountId: string; categoryAccountId: string } };
type Result = { outcome: string; reason: string | null; draft: Draft | null };

/** The ref the request gave a named account — what a model would pick from the list it was shown. */
const refOf = (req: ModelRequest, name: string) => new RegExp(`\\[(\\w+)\\] ${name}\\n`).exec(`${req.user}\n`)![1]!;

async function person(email = 'duena.borrador@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const ids = Object.fromEntries(((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[]).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  await request('POST', `/v1/spaces/${space}/entries`, { date: '2026-01-05', description: 'Saldo inicial', lines: [{ accountId: ids.bank, direction: 'debit', amountMinor: '10000000' }, { accountId: ids.opening_balance, direction: 'credit', amountMinor: '10000000' }] }, cookie, freshKey());
  const model = t.app.get(AssistantModel) as FakeAssistantModel;
  const draft = async (text: string, who = cookie) => {
    const res = await request('POST', `/v1/spaces/${space}/assistant/drafts`, { text, locale: 'es' }, who);
    return { status: res.statusCode, body: res.json() as Result };
  };
  const counts = async () => ((await t.db.execute(sql`select (select count(*) from journal_entries where space_id = ${space})::int as entries, (select count(*) from spends where space_id = ${space})::int as spends`)).rows[0] as { entries: number; spends: number });
  const netWorth = async () => (await request('GET', `/v1/spaces/${space}/net-worth`, undefined, cookie)).json().netWorthMinor as string;
  return { cookie, space, ids, model, draft, counts, netWorth };
}

const luz = (over: Record<string, unknown> = {}) => (req: ModelRequest) => ({ understood: true, amountText: '1,850', date: '2026-11-13', paymentRef: refOf(req, 'bank'), categoryRef: refOf(req, 'utilities'), payee: 'Edesur', confidence: 'high', ...over });

// The test clock reads 2026-11-14.
describe('US-134 drafts the person must approve', () => {
  it('drafts a purchase from the person’s own words — and nothing reaches the books (FR-312, AC-32.1)', async () => {
    const p = await person();
    const before = { counts: await p.counts(), net: await p.netWorth() };
    p.model.reply(luz());
    const { status, body } = await p.draft('Ayer pagué 1,850 de luz a Edesur desde el banco');
    expect(status).toBe(200);
    expect(body).toMatchObject({ outcome: 'drafted', draft: { isDraft: true, status: 'pending', confidence: 'high', proposal: { payee: 'Edesur', spentOn: '2026-11-13', amountMinor: '185000', paymentAccountId: p.ids.bank, categoryAccountId: p.ids.utilities } } });
    // AC-32.1: a draft is in no total — not net worth, not the books, not the purchases.
    expect(await p.counts()).toEqual(before.counts);
    expect(await p.netWorth()).toBe(before.net);
    expect((await request('GET', `/v1/spaces/${p.space}/spending`, undefined, p.cookie)).json().spending).toEqual([]);
    expect((await request('GET', `/v1/spaces/${p.space}/assistant/drafts`, undefined, p.cookie)).json().drafts).toHaveLength(1);
  });

  it('FR-318: recorded only by the person, through the ordinary purchase — then it is no longer a draft', async () => {
    const p = await person();
    p.model.reply(luz({ confidence: 'low' }));
    const d = (await p.draft('Ayer pagué 1,850 de luz')).body.draft!;
    // Low or high, nothing was applied: still a draft, still nothing in the books.
    expect(d).toMatchObject({ isDraft: true, confidence: 'low' });
    expect((await p.counts()).spends).toBe(0);
    t.clock.advance(60_000);
    const spend = (await request('POST', `/v1/spaces/${p.space}/spending`, { payee: d.proposal.payee, spentOn: d.proposal.spentOn, paymentAccountId: d.proposal.paymentAccountId, totalMinor: d.proposal.amountMinor, lines: [{ categoryAccountId: d.proposal.categoryAccountId, amountMinor: d.proposal.amountMinor }] }, p.cookie, freshKey())).json().spend;
    const done = await request('POST', `/v1/spaces/${p.space}/assistant/drafts/${d.id}/converted`, { spendId: spend.id }, p.cookie);
    expect(done.json().draft).toMatchObject({ isDraft: false, status: 'converted', spendId: spend.id });
    expect((await request('POST', `/v1/spaces/${p.space}/assistant/drafts/${d.id}/converted`, { spendId: spend.id }, p.cookie)).json().error.code).toBe('draft_settled');
    // Kept as decided.
    await expect(t.db.execute(sql`update assistant_drafts set status = 'pending' where id = ${d.id}`)).rejects.toThrow();
  });

  it('a draft is only linked to a purchase that person recorded after it, and only once; thrown away, it stays a draft', async () => {
    const p = await person();
    const er = await request('POST', `/v1/spaces/${p.space}/spending`, { spentOn: '2026-11-10', paymentAccountId: p.ids.bank, totalMinor: '10000', lines: [{ categoryAccountId: p.ids.utilities, amountMinor: '10000' }] }, p.cookie, freshKey());
    if (er.statusCode !== 201) throw new Error(er.body);
    const earlier = er.json().spend;
    t.clock.advance(60_000);
    p.model.reply(luz(), luz());
    const a = (await p.draft('Ayer pagué 1,850 de luz')).body.draft!;
    const b = (await p.draft('Ayer pagué 1,850 de luz')).body.draft!;
    expect((await request('POST', `/v1/spaces/${p.space}/assistant/drafts/${a.id}/converted`, { spendId: earlier.id }, p.cookie)).json().error.code).toBe('spend_not_yours');
    t.clock.advance(60_000);
    const spend = (await request('POST', `/v1/spaces/${p.space}/spending`, { spentOn: '2026-11-13', paymentAccountId: p.ids.bank, totalMinor: '185000', lines: [{ categoryAccountId: p.ids.utilities, amountMinor: '185000' }] }, p.cookie, freshKey())).json().spend;
    await request('POST', `/v1/spaces/${p.space}/assistant/drafts/${a.id}/converted`, { spendId: spend.id }, p.cookie);
    expect((await request('POST', `/v1/spaces/${p.space}/assistant/drafts/${b.id}/converted`, { spendId: spend.id }, p.cookie)).json().error.code).toBe('spend_already_linked');
    expect((await request('POST', `/v1/spaces/${p.space}/assistant/drafts/${b.id}/discard`, undefined, p.cookie)).json().draft).toMatchObject({ isDraft: true, status: 'discarded' });
    expect((await request('GET', `/v1/spaces/${p.space}/assistant/drafts`, undefined, p.cookie)).json().drafts).toEqual([]);
  });

  it('FR-315: an amount or a day the person did not write, or an account that does not exist, means no draft', async () => {
    const p = await person();
    p.model.reply(
      luz({ amountText: '1,900' }),
      luz({ amountText: '' }),
      luz({ date: '2026-11-02' }),
      luz({ date: '2026-11-20' }),
      luz({ paymentRef: 'a99' }),
      luz({ understood: false }),
      { nonsense: true },
      { kind: 'refused', model: 'fake-model', category: null },
    );
    const reasons = [];
    for (let i = 0; i < 8; i++) {
      const r = (await p.draft('Ayer pagué 1,850 de luz')).body;
      expect(r.draft).toBeNull();
      reasons.push(r.reason);
    }
    expect(reasons).toEqual(['amount_not_typed', 'amount_not_typed', 'date_not_typed', 'date_not_typed', 'unknown_account', 'not_understood', 'malformed', 'declined']);
    // A day the person did write is theirs.
    p.model.reply(luz({ date: '2026-11-02' }));
    expect((await p.draft('El 2 de noviembre pagué 1,850 de luz')).body.outcome).toBe('drafted');
    expect((await p.counts()).spends).toBe(0);
  });

  it('only for someone who could record it, in a space they belong to; drafts are each person’s own', async () => {
    const p = await person();
    const other = await person('otro@example.com');
    expect((await p.draft('Ayer pagué 1,850 de luz', other.cookie)).status).toBe(403);
    p.model.reply(luz());
    const d = (await p.draft('Ayer pagué 1,850 de luz')).body.draft!;
    expect((await request('POST', `/v1/spaces/${p.space}/assistant/drafts/${d.id}/discard`, undefined, other.cookie)).statusCode).toBe(403);
  });

  it('reads the amount exactly as typed, never a computed one', () => {
    expect(typedAmountToMinor('1,850', 'es')).toBe('185000');
    expect(typedAmountToMinor('RD$1,850.50', 'es')).toBe('185050');
    expect(typedAmountToMinor('1.850', 'es')).toBe('185000');
    expect(typedAmountToMinor('500', 'en')).toBe('50000');
    expect(typedAmountToMinor('1 850,50', 'fr')).toBe('185050');
    expect(typedAmountToMinor('mil', 'es')).toBeNull();
    expect(typedAmountToMinor('0', 'es')).toBeNull();
  });
});
