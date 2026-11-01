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

const createSpace = (cookie: string, kind: string, name: unknown) =>
  request('POST', '/v1/spaces', { kind, name }, cookie);

describe('US-005 create a business space', () => {
  it('creates a named business owned by its creator', async () => {
    const maria = await signedIn('maria@example.com');

    const res = await createSpace(maria, 'business', ' Colmado La Esquina ');

    expect(res.statusCode).toBe(201);
    expect(res.json().space).toMatchObject({
      kind: 'business',
      name: 'Colmado La Esquina',
      role: 'owner',
      functionalCurrency: 'DOP',
    });
  });

  it('business money never mixes with personal money: they are separate spaces', async () => {
    const maria = await signedIn('maria@example.com');
    const business = (await createSpace(maria, 'business', 'Colmado La Esquina')).json().space;

    const list = (await request('GET', '/v1/spaces', undefined, maria)).json().spaces;
    const personal = list.find((s: { kind: string }) => s.kind === 'personal');

    expect(list.map((s: { kind: string }) => s.kind)).toEqual(['personal', 'business']);
    expect(business.id).not.toBe(personal.id);
    expect(personal.isActive).toBe(true);
    const [row] = await t.db.select().from(spaces).where(eq(spaces.id, business.id));
    expect(row?.ownerUserId).toBe(
      (await t.db.select().from(spaces).where(eq(spaces.id, personal.id)))[0]?.ownerUserId,
    );
  });

  it('FR-011: one identity holds a personal, a household and a business space', async () => {
    const maria = await signedIn('maria@example.com');
    await createSpace(maria, 'household', 'Casa Peralta');
    await createSpace(maria, 'business', 'Colmado La Esquina');

    const kinds = (await request('GET', '/v1/spaces', undefined, maria))
      .json()
      .spaces.map((s: { kind: string }) => s.kind);

    expect(kinds).toEqual(['personal', 'household', 'business']);
  });

  it('the owner is the only member; no accountant or staff is added', async () => {
    const maria = await signedIn('maria@example.com');
    const id = (await createSpace(maria, 'business', 'Colmado La Esquina')).json().space.id;
    const members = await t.db.select().from(memberships).where(eq(memberships.spaceId, id));
    expect(members).toEqual([expect.objectContaining({ role: 'owner', status: 'active' })]);
  });

  it('another business owner cannot read it', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const id = (await createSpace(maria, 'business', 'Colmado La Esquina')).json().space.id;
    await createSpace(luis, 'business', 'Ferretería Luis');

    expect((await request('GET', `/v1/spaces/${id}`, undefined, luis)).statusCode).toBe(403);
    const his = (await request('GET', '/v1/spaces', undefined, luis)).json().spaces;
    expect(his.map((s: { name: string | null }) => s.name)).toEqual([null, 'Ferretería Luis']);
  });

  it('requires a name', async () => {
    const maria = await signedIn('maria@example.com');
    const res = await createSpace(maria, 'business', '');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_failed');
  });
});
