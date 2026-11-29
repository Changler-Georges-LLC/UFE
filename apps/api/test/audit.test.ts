import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';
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
const freshKey = () => `audit-test-${++keys}-0000`;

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


async function space(kind: 'business' | 'personal', email = 'dona@example.com') {
  const cookie = await signedIn(email);
  const id: string =
    kind === 'business'
      ? (await request('POST', '/v1/spaces', { kind: 'business', name: 'Colmado Doña Rosa' }, cookie)).json().space.id
      : (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces[0].id;
  const list = async (): Promise<Acc[]> => (await request('GET', `/v1/spaces/${id}/accounts`, undefined, cookie)).json().accounts;
  const ids = Object.fromEntries((await list()).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const post = async (path: string, body: Record<string, unknown>) => {
    const res = await request('POST', `/v1/spaces/${id}/${path}`, body, cookie, freshKey());
    if (res.statusCode >= 300) throw new Error(`${path}: ${res.body}`);
    return res.json();
  };
  const rollover = async (month: string) => (await request('GET', `/v1/spaces/${id}/periods/rollover?month=${month}`, undefined, cookie)).json().rollover;
  return { cookie, id, ids, list, post, rollover };
}

type Event = { id: string; seq: number; at: string; action: string; objectTable: string; objectId: string | null; hidden: boolean; actor: { id: string; email: string } | null; requestId: string | null; beforeHash: string | null; afterHash: string | null; changed: string[] | null };
const trail = async (cookie: string, spaceId: string, query = '') => {
  const res = await request('GET', `/v1/spaces/${spaceId}/audit${query}`, undefined, cookie);
  if (res.statusCode !== 200) throw new Error(res.body);
  return res.json() as { events: Event[]; next: number | null };
};
const me = async (cookie: string) => (await request('GET', '/v1/auth/session', undefined, cookie)).json().user.id as string;

// The test clock reads 2026-11-14.
describe('US-067 an audit trail', () => {
  it('AC-12.3: a posted entry shows who created it, when, and in which request', async () => {
    const b = await space('business');
    const res = await request('POST', `/v1/spaces/${b.id}/entries`, { date: '2026-11-10', description: 'Compra de hielo', lines: [{ accountId: b.ids.other_expense, direction: 'debit', amountMinor: '25000' }, { accountId: b.ids.cash_register, direction: 'credit', amountMinor: '25000' }] }, b.cookie, freshKey());
    expect(res.statusCode).toBe(201);
    const requestId = res.headers['x-request-id'] as string;
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    const entryId = res.json().entry.id as string;

    const { events } = await trail(b.cookie, b.id, `?object=${entryId}`);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'insert', objectTable: 'journal_entries', objectId: entryId, requestId, actor: { id: await me(b.cookie), email: 'dona@example.com' }, hidden: false });
    expect(Date.parse(events[0]!.at)).not.toBeNaN();
    // The after-reference is the record's own hash: anyone with the record can check it.
    const row = ((await t.db.execute(sql`select to_jsonb(e)::text as j from journal_entries e where id = ${entryId}`)).rows[0] as { j: string }).j;
    expect(events[0]!.afterHash).toBe(createHash('sha256').update(row).digest('hex'));
    expect(events[0]!.beforeHash).toBeNull();
    // A caller's own request id is kept when it sends one.
    const mine = await t.app.inject({ method: 'POST', url: `/v1/spaces/${b.id}/customers`, payload: { name: 'Colmado Pepe' }, headers: { cookie: `${SESSION_COOKIE}=${b.cookie}`, 'idempotency-key': freshKey(), 'x-request-id': 'caja-2026-11-10-0001' } });
    expect(mine.headers['x-request-id']).toBe('caja-2026-11-10-0001');
    expect((await trail(b.cookie, b.id, `?object=${mine.json().customer.id}`)).events[0]!.requestId).toBe('caja-2026-11-10-0001');
  });

  it('FR-135: changes record before and after references and what changed; every space table is covered', async () => {
    const b = await space('business');
    const goal = (await b.post('goals', { name: 'Nevera nueva', targetMinor: '15000000', targetDate: '2027-06-30' })).goal.id;
    await request('PATCH', `/v1/spaces/${b.id}/goals/${goal}`, { targetMinor: '16000000' }, b.cookie);
    const events = (await trail(b.cookie, b.id, `?object=${goal}`)).events;
    const update = events.find((e) => e.action === 'update' && e.objectTable === 'goals')!;
    expect(update.changed).toContain('target_minor');
    expect(update.beforeHash).not.toBe(update.afterHash);
    const insert = events.find((e) => e.action === 'insert' && e.objectTable === 'goals')!;
    expect(insert.afterHash).toBe(update.beforeHash);
    // The edit's history row is part of the trail too.
    expect(events.some((e) => e.objectTable === 'goal_events')).toBe(true);
    // Creating the space, its chart, its owner: all there, all by the person who did it.
    const all = await trail(b.cookie, b.id, '?limit=200');
    expect(all.events.some((e) => e.objectTable === 'spaces' && e.action === 'insert')).toBe(true);
    expect(all.events.every((e) => e.actor?.email === 'dona@example.com')).toBe(true);

    // Every table holding a space's records carries the audit triggers — a new one fails here until it does.
    const kept = new Set(['journal_lines', 'sale_lines', 'supplier_bill_lines', 'spend_lines', 'refund_lines', 'payslip_deductions', 'import_rows']);
    const tables = (await t.db.execute(sql`
      select c.relname,
             exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'space_id' and not a.attisdropped) as has_space,
             array(select t.tgname::text from pg_trigger t where t.tgrelid = c.oid and t.tgname like 'audit_%' order by 1) as triggers
        from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname not like '\\_\\_%'
    `)).rows as { relname: string; has_space: boolean; triggers: string[] }[];
    const audited = new Set(tables.filter((x) => x.triggers.includes('audit_insert') && x.triggers.includes('audit_change')).map((x) => x.relname));
    // US-124: a consolidation is the person's own report definition over businesses, not any business's record.
    // Feedback is a person's message to the team, not a record of any space; it goes with their account.
    const personal = new Set(['consolidation_groups', 'consolidation_members', 'consolidation_eliminations', 'consolidation_elimination_lines', 'combined_links', 'feedback']);
    for (const x of tables) {
      if (personal.has(x.relname)) continue;
      if (['audit_events', 'access_audit', 'users', 'sessions', 'auth_attempts', 'email_verification_tokens', 'password_reset_tokens', 'deletion_offers', 'account_deletions', 'plan_catalogues', 'plan_prices', 'commercial_events', 'promotions', 'guidance_articles', 'rule_sets', 'rule_sources', 'rule_reviews', 'rule_incidents', 'holidays', 'notifications', 'notification_preferences', 'connection_credentials'].includes(x.relname) || kept.has(x.relname)) continue;
      expect(audited.has(x.relname), `${x.relname} is not audited`).toBe(true);
    }
  });

  it('FR-136: only the owner reads the trail; paging goes back in time', async () => {
    const ana = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
    const pedro = await signedIn('pedro@example.com');
    await request('POST', `/v1/spaces/${casa}/invitations`, { email: 'pedro@example.com', role: 'administrator' }, ana);
    const job = t.mail.jobs.at(-1);
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, pedro);

    expect((await request('GET', `/v1/spaces/${casa}/audit`, undefined, pedro)).statusCode).toBe(403);
    const outsider = await signedIn('luis@example.com');
    expect((await request('GET', `/v1/spaces/${casa}/audit`, undefined, outsider)).statusCode).toBe(403);
    // Not through the database either: as Pedro, the trail has no rows.
    const pedroId = await me(pedro);
    const seen = await t.db.transaction(async (tx) => {
      await tx.execute(sql`set local role ufe_app`);
      await tx.execute(sql`select set_config('app.user_id', ${pedroId}, true)`);
      return Number(((await tx.execute(sql`select count(*) as n from audit_events where space_id = ${casa}`)).rows[0] as { n: string }).n);
    });
    expect(seen).toBe(0);

    const first = await trail(ana, casa, '?limit=5');
    expect(first.events).toHaveLength(5);
    expect(first.next).toBe(first.events[4]!.seq);
    const second = await trail(ana, casa, `?limit=5&before=${first.next}`);
    expect(second.events[0]!.seq).toBeLessThan(first.events[4]!.seq);
    // Pedro's acceptance is in Ana's trail, named as his.
    expect((await trail(ana, casa, '?limit=200')).events.some((e) => e.objectTable === 'memberships' && e.actor?.email === 'pedro@example.com')).toBe(true);
  });

  it('FR-071: a member’s private account changes show in the trail, but not which or how', async () => {
    const ana = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
    const pedro = await signedIn('pedro@example.com');
    await request('POST', `/v1/spaces/${casa}/invitations`, { email: 'pedro@example.com', role: 'administrator' }, ana);
    const job = t.mail.jobs.at(-1);
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, pedro);
    const wallet = (await request('POST', `/v1/spaces/${casa}/accounts`, { kind: 'cash', name: 'Cartera de Pedro', openingBalanceMinor: '100000', openingDate: '2026-11-01' }, pedro, freshKey())).json().account.id as string;

    const events = (await trail(ana, casa, '?limit=200')).events.filter((e) => e.actor?.email === 'pedro@example.com');
    const accountEvents = events.filter((e) => e.objectTable === 'accounts');
    expect(accountEvents.length).toBeGreaterThan(0);
    for (const e of accountEvents) expect(e).toMatchObject({ hidden: true, objectId: null, afterHash: null, changed: null });
    expect(JSON.stringify(events)).not.toContain(wallet);
    // Once Pedro shares it with the household, Ana can see which account it was.
    await request('PUT', `/v1/spaces/${casa}/accounts/${wallet}/sharing`, { visibility: 'space' }, pedro);
    const after = (await trail(ana, casa, '?limit=200')).events.filter((e) => e.objectTable === 'accounts' && e.actor?.email === 'pedro@example.com');
    expect(after.some((e) => e.objectId === wallet && !e.hidden)).toBe(true);
  });

  it('AC-12.5: an audit record cannot be changed or removed — not by the app, not by the table owner', async () => {
    const b = await space('business');
    const { events } = await trail(b.cookie, b.id, '?limit=1');
    const id = events[0]!.id;
    for (const attempt of [sql`update audit_events set action = 'delete' where id = ${id}`, sql`delete from audit_events where id = ${id}`, sql`truncate audit_events`]) {
      await expect(t.db.execute(attempt)).rejects.toThrow();
    }
    // As the app's role: no right to write it at all, not even to add a forged record.
    const asApp = (q: ReturnType<typeof sql>) =>
      t.db.transaction(async (tx) => {
        await tx.execute(sql`set local role ufe_app`);
        await tx.execute(q);
      });
    await expect(asApp(sql`update audit_events set action = 'delete' where id = ${id}`)).rejects.toThrow();
    await expect(asApp(sql`delete from audit_events where id = ${id}`)).rejects.toThrow();
    await expect(asApp(sql`insert into audit_events (space_id, action, object_table) values (${b.id}, 'insert', 'forged')`)).rejects.toThrow();
    expect((await trail(b.cookie, b.id, '?limit=1')).events[0]).toEqual(events[0]);
  });
});
