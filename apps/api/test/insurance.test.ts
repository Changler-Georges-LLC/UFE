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

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string, headers: Record<string, string> = {}) {
  return t.app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...headers } });
}
async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  return (await request('POST', '/v1/auth/session', { email, password: PASSWORD })).cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}
const again = async (email: string) => (await request('POST', '/v1/auth/session', { email, password: PASSWORD })).cookies.find((c) => c.name === SESSION_COOKIE)!.value;
const run = () => request('POST', '/v1/internal/reminders/run', undefined, undefined, { 'x-internal-token': TOKEN });

async function household() {
  const cookie = await signedIn('ana@example.com');
  const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, cookie)).json().space.id;
  return { cookie, casa, base: `/v1/spaces/${casa}/insurance` };
}
const policy = {
  insurer: 'Seguros Reservas',
  policyNumber: 'AUT-55821',
  kind: 'vehicle',
  insured: 'Toyota Corolla 2019',
  coverage: 'Daños propios y a terceros, con deducible de RD$15,000.',
  sumInsuredMinor: '95000000',
  premiumMinor: '3200000',
  premiumCadence: 'annual',
  startsOn: '2025-12-01',
  endsOn: '2026-12-01',
};
type Policy = { id: string; state: string; daysToEnd: number; coverageSource: string; currentTerm: { startsOn: string; endsOn: string }; terms: unknown[]; claims: Record<string, unknown>[] };

// The test clock reads 2026-11-14.
describe('US-114 policies and renewals, organised — claims attributed, never interpreted', () => {
  it('FR-258: a policy records its coverage and that the person entered it; a source cannot be claimed', async () => {
    const h = await household();
    const res = await request('POST', h.base, { ...policy, endsOn: '2027-11-14' }, h.cookie);
    expect(res.statusCode).toBe(201);
    expect(res.json().policy).toMatchObject({ insurer: 'Seguros Reservas', coverage: policy.coverage, coverageSource: 'user_entered', state: 'active', daysToEnd: 365, sumInsuredMinor: '95000000' });
    expect((await request('POST', h.base, { ...policy, coverageSource: 'partner_verified' }, h.cookie)).statusCode).toBe(400);
    expect((await request('POST', h.base, { ...policy, endsOn: '2025-11-01' }, h.cookie)).json().error.code).toBe('term_order');
    expect((await request('GET', h.base, undefined, await signedIn('luis@example.com'))).statusCode).toBe(403);
  });

  it('cover does not lapse unnoticed: a renewal is raised a month ahead, again if it lapses — once each — and a new term clears it', async () => {
    const h = await household();
    const p = (await request('POST', h.base, policy, h.cookie)).json().policy as Policy;
    expect(p).toMatchObject({ state: 'renewing_soon', daysToEnd: 17 });
    await run();
    await run();
    const notices = async (cookie: string) => ((await request('GET', '/v1/me/notifications', undefined, cookie)).json().notifications as { kind: string; href: string; details: Record<string, string> }[]).filter((n) => n.kind === 'policy_renewing');
    expect(await notices(h.cookie)).toEqual([expect.objectContaining({ href: `/seguros#p-${p.id}`, details: { label: 'Seguros Reservas · Toyota Corolla 2019', date: '2026-12-01', when: 'soon' } })]);

    t.clock.advance(19 * DAY); // 3 December: no renewal recorded
    const cookie = await again('ana@example.com');
    expect(((await request('GET', h.base, undefined, cookie)).json().policies as Policy[])[0]).toMatchObject({ state: 'lapsed', daysToEnd: -2 });
    await run();
    expect((await notices(cookie)).map((n) => n.details.when)).toEqual(['late', 'soon']);

    const renewed = (await request('POST', `${h.base}/${p.id}/renew`, { endsOn: '2027-12-01' }, cookie)).json().policy as Policy;
    expect(renewed).toMatchObject({ state: 'active', currentTerm: { startsOn: '2026-12-01', endsOn: '2027-12-01' } });
    expect(renewed.terms).toHaveLength(2);
    // Ended on purpose: nothing more is raised for it.
    const ended = (await request('POST', `${h.base}/${p.id}/end`, { endedOn: '2026-12-03' }, cookie)).json().policy as Policy;
    expect(ended.state).toBe('ended');
    expect((await request('POST', `${h.base}/${p.id}/renew`, { endsOn: '2028-12-01' }, cookie)).json().error.code).toBe('policy_ended');
  });

  it('FR-259, AC-25.4: a claim’s status is attributed to the insurer or to the person — two lanes, never one blended status', async () => {
    const h = await household();
    const p = (await request('POST', h.base, policy, h.cookie)).json().policy as Policy;
    const filed = (await request('POST', `${h.base}/${p.id}/claims`, { incidentOn: '2026-11-10', description: 'Choque en la Av. 27 de Febrero.', reportedOn: '2026-11-11' }, h.cookie)).json().policy as Policy;
    const claim = filed.claims[0] as { id: string };
    const updated = (await request('POST', `${h.base}/claims/${claim.id}/statuses`, { status: 'in_review', reportedOn: '2026-11-13', note: 'Me llamaron para la inspección.' }, h.cookie)).json().policy as Policy;
    const c = updated.claims[0]!;
    expect(c).toMatchObject({ byUser: { latest: { status: 'in_review', source: 'user' } }, byInsurer: { latest: null, history: [] } });
    expect(c).not.toHaveProperty('status');
    expect((c.byUser as { history: unknown[] }).history).toHaveLength(2);
    // The person cannot speak as the insurer.
    expect((await request('POST', `${h.base}/claims/${claim.id}/statuses`, { status: 'approved', reportedOn: '2026-11-14', source: 'insurer' }, h.cookie)).statusCode).toBe(400);
    // An insurer's report (as a partner would deliver it) sits in its own lane, beside the person's.
    await t.db.execute(sql`insert into insurance_claim_statuses (space_id, claim_id, status, source, reported_on, recorded_at) values (${h.casa}, ${claim.id}, 'info_requested', 'insurer', '2026-11-14', now())`);
    const both = ((await request('GET', h.base, undefined, h.cookie)).json().policies as Policy[])[0]!.claims[0]!;
    expect(both).toMatchObject({ byInsurer: { latest: { status: 'info_requested', source: 'insurer' } }, byUser: { latest: { status: 'in_review', source: 'user' } } });
    // A person's report names its person; nothing reported is ever rewritten.
    await expect(t.db.execute(sql`insert into insurance_claim_statuses (space_id, claim_id, status, source, reported_on, recorded_at) values (${h.casa}, ${claim.id}, 'paid', 'user', '2026-11-14', now())`)).rejects.toThrow();
    await expect(t.db.execute(sql`update insurance_claim_statuses set status = 'paid'`)).rejects.toThrow();
  });

  it('FR-260: no estimated payout and no reading of an exclusion — none can be sent, none is kept', async () => {
    const h = await household();
    expect((await request('POST', h.base, { ...policy, estimatedPayoutMinor: '500000' }, h.cookie)).statusCode).toBe(400);
    const p = (await request('POST', h.base, policy, h.cookie)).json().policy as Policy;
    expect((await request('POST', `${h.base}/${p.id}/claims`, { incidentOn: '2026-11-10', description: 'x'.repeat(5), reportedOn: '2026-11-11', covered: true }, h.cookie)).statusCode).toBe(400);
    const columns = (await t.db.execute(sql`select column_name from information_schema.columns where table_name like 'insurance_%'`)).rows.map((r) => (r as { column_name: string }).column_name);
    for (const col of columns) expect(col).not.toMatch(/estimat|payout|settlement|exclusion|covered|eligib/);
  });

  it('dates make sense: nothing after today, no status before the incident', async () => {
    const h = await household();
    const p = (await request('POST', h.base, policy, h.cookie)).json().policy as Policy;
    expect((await request('POST', `${h.base}/${p.id}/claims`, { incidentOn: '2026-11-20', description: 'Futuro', reportedOn: '2026-11-20' }, h.cookie)).json().error.code).toBe('date_future');
    expect((await request('POST', `${h.base}/${p.id}/claims`, { incidentOn: '2026-11-10', description: 'Antes', reportedOn: '2026-11-09' }, h.cookie)).json().error.code).toBe('before_incident');
  });
});
