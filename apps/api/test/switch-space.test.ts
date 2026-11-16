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

function request(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, cookie?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {},
  });
}

async function signIn(email: string): Promise<string> {
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email');
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  return signIn(email);
}

async function createSpace(cookie: string, kind: 'household' | 'business', name: string): Promise<string> {
  return (await request('POST', '/v1/spaces', { kind, name }, cookie)).json().space.id;
}

const switchTo = (cookie: string, spaceId: unknown) => request('PUT', '/v1/auth/session/space', { spaceId }, cookie);

async function activeId(cookie: string): Promise<string> {
  return (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
}

async function personalId(cookie: string): Promise<string> {
  const list = (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces;
  return list.find((s: { kind: string }) => s.kind === 'personal').id;
}

describe('US-006 switch between spaces without signing out', () => {
  it('FR-006: switches the active space with the same session cookie', async () => {
    const maria = await signedIn('maria@example.com');
    const business = await createSpace(maria, 'business', 'Colmado La Esquina');

    const res = await switchTo(maria, business);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ activeSpaceId: business });
    expect(res.cookies).toHaveLength(0);
    expect(await activeId(maria)).toBe(business);
    const list = (await request('GET', '/v1/spaces', undefined, maria)).json().spaces;
    expect(list.filter((s: { isActive: boolean }) => s.isActive).map((s: { id: string }) => s.id)).toEqual([business]);
  });

  it('works across all three kinds and back', async () => {
    const maria = await signedIn('maria@example.com');
    const household = await createSpace(maria, 'household', 'Casa Peralta');
    const business = await createSpace(maria, 'business', 'Colmado La Esquina');
    const personal = await personalId(maria);

    for (const id of [household, business, personal, business]) {
      expect((await switchTo(maria, id)).statusCode).toBe(200);
      expect(await activeId(maria)).toBe(id);
    }
  });

  it('the choice belongs to the session: another device stays where it was', async () => {
    const laptop = await signedIn('maria@example.com');
    const phone = await signIn('maria@example.com');
    const business = await createSpace(laptop, 'business', 'Colmado La Esquina');

    await switchTo(laptop, business);

    expect(await activeId(laptop)).toBe(business);
    expect(await activeId(phone)).toBe(await personalId(phone));
  });

  it('FR-004: a new sign-in lands on the personal space again', async () => {
    const maria = await signedIn('maria@example.com');
    await switchTo(maria, await createSpace(maria, 'business', 'Colmado La Esquina'));

    const fresh = await signIn('maria@example.com');

    expect(await activeId(fresh)).toBe(await personalId(fresh));
  });

  it('AC-01.4: switching to someone else’s space is refused and changes nothing', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const his = await createSpace(luis, 'business', 'Ferretería Luis');
    const before = await activeId(maria);

    const res = await switchTo(maria, his);

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('forbidden');
    expect(await activeId(maria)).toBe(before);
  });

  it('a space that does not exist gets the same refusal', async () => {
    const maria = await signedIn('maria@example.com');
    const res = await switchTo(maria, '6f1c1f5e-2b51-4c35-9a3e-5d1f0a7c9b10');
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('forbidden');
  });

  it('refuses a malformed id', async () => {
    const maria = await signedIn('maria@example.com');
    const res = await switchTo(maria, 'not-a-uuid');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_failed');
  });

  it('requires a signed-in user', async () => {
    const res = await request('PUT', '/v1/auth/session/space', { spaceId: '6f1c1f5e-2b51-4c35-9a3e-5d1f0a7c9b10' });
    expect(res.statusCode).toBe(401);
  });

  it('FR-010: losing the membership of the active space drops the session back to personal', async () => {
    const maria = await signedIn('maria@example.com');
    const household = await createSpace(maria, 'household', 'Casa Peralta');
    await switchTo(maria, household);

    await t.db.update(memberships).set({ status: 'removed', removedAt: t.clock.now() }).where(eq(memberships.spaceId, household));

    expect(await activeId(maria)).toBe(await personalId(maria));
    const list = (await request('GET', '/v1/spaces', undefined, maria)).json().spaces;
    expect(list.map((s: { id: string }) => s.id)).not.toContain(household);
  });

  it('the database will not point a session at a space that does not exist', async () => {
    const maria = await signedIn('maria@example.com');
    const household = await createSpace(maria, 'household', 'Casa Peralta');
    await switchTo(maria, household);
    await expect(t.db.delete(spaces).where(eq(spaces.id, household))).rejects.toThrow();
  });
});
