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
const freshKey = () => `onboarding-test-${++keys}-0000`;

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

async function signIn(email: string): Promise<string> {
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

function as(cookie: string) {
  const get = async (url: string) => (await request('GET', url, undefined, cookie)).json();
  const post = (url: string, body: Record<string, unknown>, key?: string) => request('POST', url, body, cookie, key);
  const onboarding = async () => (await get('/v1/onboarding')).onboarding;
  const step = async (step: string) => (await post('/v1/onboarding/step', { step })).json();
  return { get, post, onboarding, step };
}

// The test clock reads 2026-11-14.
describe('US-059 onboarding by path, to a working available-money figure', () => {
  it('AC-11.1: the personal path ends at an available-money figure that exists and is explained', async () => {
    const u = as(await signedIn('ana@example.com'));
    expect(await u.onboarding()).toMatchObject({ status: 'not_started', stepNumber: 1, steps: ['path', 'money', 'income', 'commitments', 'done'], fresh: true });

    const started = (await u.post('/v1/onboarding/start', { path: 'personal' })).json().onboarding;
    expect(started).toMatchObject({ status: 'in_progress', path: 'personal', step: 'money', stepNumber: 2 });
    const space = started.spaceId as string;
    expect((await u.get('/v1/auth/session')).activeSpaceId).toBe(space);

    // Step two: the money there is today.
    expect((await u.post(`/v1/spaces/${space}/accounts`, { kind: 'bank', name: 'Banco Popular', openingBalanceMinor: '4500000' }, freshKey())).statusCode).toBe(201);
    await u.step('income');
    // Step three: what comes in — counted only once it arrives.
    expect((await u.post(`/v1/spaces/${space}/income-rules`, { source: 'Salario', amountMinor: '6000000', cadence: 'monthly', dayOfMonth: 30, startsOn: '2026-11-30' }, freshKey())).statusCode).toBe(201);
    await u.step('commitments');
    // Step four: what must be paid this month.
    expect((await u.post(`/v1/spaces/${space}/obligations`, { kind: 'recurring_bill', payee: 'Alquiler', amountMinor: '1800000', cadence: 'monthly', dayOfMonth: 28, startsOn: '2026-11-28' }, freshKey())).statusCode).toBe(201);
    const done = (await u.step('done')).onboarding;
    expect(done).toMatchObject({ status: 'completed', step: 'done', stepNumber: 5, fresh: false });

    const available = await u.get(`/v1/spaces/${space}/available-money?horizon=month`);
    expect(available.totalMinor).toBe('2700000');
    // Explained: what it is made of, and what was left out on purpose — the salary, until it arrives.
    expect(available.components.find((c: { key: string }) => c.key === 'banks')).toMatchObject({ amountMinor: '4500000' });
    expect(available.components.find((c: { key: string }) => c.key === 'commitments')).toMatchObject({ amountMinor: '1800000', sign: -1 });
    expect(available.excluded.map((e: { key: string }) => e.key)).toContain('expected_income');
  });

  it('AC-11.2: abandoned at step four, it resumes at step four — on a new sign-in', async () => {
    const first = as(await signedIn('rosa@example.com'));
    const started = (await first.post('/v1/onboarding/start', { path: 'business', spaceName: 'Colmado Doña Rosa' })).json().onboarding;
    expect(started).toMatchObject({ path: 'business', step: 'money' });
    expect((await first.get(`/v1/spaces/${started.spaceId}`)).space).toMatchObject({ kind: 'business', name: 'Colmado Doña Rosa' });
    // A step cannot be skipped over…
    expect((await first.step('done')).error.code).toBe('onboarding_step_ahead');
    await first.step('income');
    const four = (await first.step('commitments')).onboarding;
    expect(four).toMatchObject({ step: 'commitments', stepNumber: 4 });

    // …and leaving changes nothing: a new session, on another device, continues at step four.
    const again = as(await signIn('rosa@example.com'));
    expect(await again.onboarding()).toMatchObject({ status: 'in_progress', path: 'business', spaceId: started.spaceId, step: 'commitments', stepNumber: 4 });
    // Going back a step is allowed.
    expect((await again.step('money')).onboarding.stepNumber).toBe(2);
  });

  it('FR-119: a household path makes the household, and onboarding can be left and started again', async () => {
    const u = as(await signedIn('luis@example.com'));
    expect((await u.post('/v1/onboarding/start', { path: 'household' })).json().error.code).toBe('space_name_required');
    const started = (await u.post('/v1/onboarding/start', { path: 'household', spaceName: 'Casa' })).json().onboarding;
    expect((await u.get(`/v1/spaces/${started.spaceId}`)).space).toMatchObject({ kind: 'household', name: 'Casa' });
    expect((await u.post('/v1/onboarding/start', { path: 'personal' })).json().error.code).toBe('onboarding_in_progress');
    expect((await u.post('/v1/onboarding/dismiss', {})).json().onboarding.status).toBe('dismissed');
    expect((await u.step('income')).error.code).toBe('onboarding_not_in_progress');
    expect((await u.post('/v1/onboarding/start', { path: 'personal' })).json().onboarding).toMatchObject({ status: 'in_progress', path: 'personal' });
    // Someone who just wants to look around can leave before starting.
    const v = as(await signedIn('vera@example.com'));
    expect((await v.post('/v1/onboarding/dismiss', {})).json().onboarding.status).toBe('dismissed');
  });
});
