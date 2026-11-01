import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { memberships, spaces } from '../src/db/schema';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

function request(method: 'GET' | 'POST', url: string, payload?: unknown, cookie?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {},
  });
}

async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email');
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

const createHousehold = (cookie: string, name: unknown = 'Casa Peralta') =>
  request('POST', '/v1/spaces', { kind: 'household', name }, cookie);

describe('US-004 create a household space', () => {
  it('creates a named household owned by its creator', async () => {
    const maria = await signedIn('maria@example.com');

    const res = await createHousehold(maria, '  Casa Peralta  ');

    expect(res.statusCode).toBe(201);
    expect(res.json().space).toMatchObject({
      id: expect.any(String),
      kind: 'household',
      name: 'Casa Peralta',
      role: 'owner',
      functionalCurrency: 'DOP',
      timezone: 'America/Santo_Domingo',
    });
  });

  it('keeps shared money separate: the household is its own space, beside the personal one', async () => {
    const maria = await signedIn('maria@example.com');
    const household = (await createHousehold(maria)).json().space;

    const list = (await request('GET', '/v1/spaces', undefined, maria)).json().spaces;

    expect(list.map((s: { kind: string }) => s.kind)).toEqual(['personal', 'household']);
    const personal = list.find((s: { kind: string }) => s.kind === 'personal');
    expect(personal.id).not.toBe(household.id);
    // Creating a space does not move the session out of the personal space.
    expect(personal.isActive).toBe(true);
    expect(list.find((s: { id: string }) => s.id === household.id).isActive).toBe(false);
  });

  it('FR-069: nothing is shared at creation; the creator is the only member', async () => {
    const maria = await signedIn('maria@example.com');
    const id = (await createHousehold(maria)).json().space.id;

    const members = await t.db.select().from(memberships).where(eq(memberships.spaceId, id));

    expect(members).toEqual([expect.objectContaining({ role: 'owner', status: 'active' })]);
  });

  it('nobody else can see it', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const id = (await createHousehold(maria)).json().space.id;

    expect((await request('GET', `/v1/spaces/${id}`, undefined, luis)).statusCode).toBe(403);
    const his = (await request('GET', '/v1/spaces', undefined, luis)).json().spaces;
    expect(his.map((s: { id: string }) => s.id)).not.toContain(id);
  });

  it('FR-005: a user may hold several households', async () => {
    const maria = await signedIn('maria@example.com');
    expect((await createHousehold(maria, 'Casa Peralta')).statusCode).toBe(201);
    expect((await createHousehold(maria, 'Apartamento de mamá')).statusCode).toBe(201);
    const list = (await request('GET', '/v1/spaces', undefined, maria)).json().spaces;
    expect(list.filter((s: { kind: string }) => s.kind === 'household')).toHaveLength(2);
  });

  it('requires a signed-in user', async () => {
    const res = await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' });
    expect(res.statusCode).toBe(401);
    expect(await t.db.select().from(spaces)).toHaveLength(0);
  });

  it.each([
    ['a missing name', { kind: 'household' }],
    ['a blank name', { kind: 'household', name: '   ' }],
    ['a name over 80 characters', { kind: 'household', name: 'x'.repeat(81) }],
    ['a second personal space', { kind: 'personal', name: 'Otra' }],
    ['an unknown kind', { kind: 'club', name: 'Club' }],
  ])('refuses %s and writes nothing', async (_label, payload) => {
    const maria = await signedIn('maria@example.com');
    const before = (await t.db.select().from(spaces)).length;

    const res = await request('POST', '/v1/spaces', payload, maria);

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_failed');
    expect(await t.db.select().from(spaces)).toHaveLength(before);
  });
});
