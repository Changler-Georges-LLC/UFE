import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canRemove } from '../src/authz/permissions';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { invitations, memberships, Role, users } from '../src/db/schema';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, cookie?: string) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {},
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

async function userId(email: string): Promise<string> {
  const [user] = await t.db.select().from(users).where(eq(users.email, email));
  return user!.id;
}

async function createSpace(cookie: string, kind: 'household' | 'business', name: string): Promise<string> {
  return (await request('POST', '/v1/spaces', { kind, name }, cookie)).json().space.id;
}

/** Joins through the real invitation flow, so removal is tested against genuine memberships. */
async function join(ownerCookie: string, spaceId: string, email: string, role: Role, memberCookie: string) {
  await request('POST', `/v1/spaces/${spaceId}/invitations`, { email, role }, ownerCookie);
  const job = t.mail.jobs.at(-1);
  if (job?.kind !== 'space-invitation') throw new Error('no invitation email');
  const res = await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, memberCookie);
  if (res.statusCode !== 200) throw new Error(`accept failed: ${res.body}`);
}

const remove = (cookie: string, spaceId: string, memberId: string) =>
  request('DELETE', `/v1/spaces/${spaceId}/members/${memberId}`, undefined, cookie);

describe('FR-010 remove a member', () => {
  it('AC-01.7: a removed member is denied on their very next request', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    await join(maria, casa, 'luis@example.com', 'contributor', luis);
    expect((await request('GET', `/v1/spaces/${casa}`, undefined, luis)).statusCode).toBe(200);

    const res = await remove(maria, casa, await userId('luis@example.com'));

    expect(res.statusCode).toBe(204);
    // Same session cookie, no sign-out: access is gone anyway.
    expect((await request('GET', `/v1/spaces/${casa}`, undefined, luis)).statusCode).toBe(403);
    const his = (await request('GET', '/v1/spaces', undefined, luis)).json().spaces;
    expect(his.map((s: { id: string }) => s.id)).not.toContain(casa);
  });

  it('a session working in the space falls back to the personal space', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    await join(maria, casa, 'luis@example.com', 'viewer', luis);
    expect((await request('GET', '/v1/auth/session', undefined, luis)).json().activeSpaceId).toBe(casa);

    await remove(maria, casa, await userId('luis@example.com'));

    const active = (await request('GET', '/v1/auth/session', undefined, luis)).json().activeSpaceId;
    const personal = (await request('GET', '/v1/spaces', undefined, luis)).json().spaces[0];
    expect(personal.kind).toBe('personal');
    expect(active).toBe(personal.id);
  });

  it('AC-01.7: the membership is kept and marked, so history stays attributed', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    await join(maria, casa, 'luis@example.com', 'contributor', luis);
    const luisId = await userId('luis@example.com');

    await remove(maria, casa, luisId);

    const rows = await t.db
      .select()
      .from(memberships)
      .where(and(eq(memberships.spaceId, casa), eq(memberships.userId, luisId)));
    expect(rows).toEqual([
      expect.objectContaining({
        role: 'contributor',
        status: 'removed',
        removedAt: t.clock.now(),
        removedByUserId: await userId('maria@example.com'),
      }),
    ]);
    // Their account is untouched; only this space's access ended.
    expect(await t.db.select().from(users).where(eq(users.id, luisId))).toHaveLength(1);
    const members = (await request('GET', `/v1/spaces/${casa}/members`, undefined, maria)).json().members;
    expect(members.map((m: { email: string }) => m.email)).toEqual(['maria@example.com']);
  });

  it('invitations the removed member sent die with their authority', async () => {
    const maria = await signedIn('maria@example.com');
    const ana = await signedIn('ana@example.com');
    const colmado = await createSpace(maria, 'business', 'Colmado La Esquina');
    await join(maria, colmado, 'ana@example.com', 'administrator', ana);
    await request('POST', `/v1/spaces/${colmado}/invitations`, { email: 'pedro@example.com', role: 'viewer' }, ana);

    await remove(maria, colmado, await userId('ana@example.com'));

    const [sent] = await t.db.select().from(invitations).where(eq(invitations.email, 'pedro@example.com'));
    expect(sent?.status).toBe('revoked');
  });

  it('a removed member can be invited back later', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    await join(maria, casa, 'luis@example.com', 'contributor', luis);
    await remove(maria, casa, await userId('luis@example.com'));

    await join(maria, casa, 'luis@example.com', 'viewer', luis);

    expect((await request('GET', `/v1/spaces/${casa}`, undefined, luis)).json().space.role).toBe('viewer');
  });
});

describe('who may remove whom', () => {
  it('nobody can remove the owner', async () => {
    const maria = await signedIn('maria@example.com');
    const ana = await signedIn('ana@example.com');
    const colmado = await createSpace(maria, 'business', 'Colmado La Esquina');
    await join(maria, colmado, 'ana@example.com', 'administrator', ana);

    const res = await remove(ana, colmado, await userId('maria@example.com'));

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('cannot_remove_owner');
  });

  it('removal is not how someone leaves', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const res = await remove(maria, casa, await userId('maria@example.com'));
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('cannot_remove_self');
  });

  it('an administrator removes contributors but not another administrator', async () => {
    const maria = await signedIn('maria@example.com');
    const ana = await signedIn('ana@example.com');
    const pedro = await signedIn('pedro@example.com');
    const luis = await signedIn('luis@example.com');
    const colmado = await createSpace(maria, 'business', 'Colmado La Esquina');
    await join(maria, colmado, 'ana@example.com', 'administrator', ana);
    await join(maria, colmado, 'pedro@example.com', 'administrator', pedro);
    await join(maria, colmado, 'luis@example.com', 'contributor', luis);

    expect((await remove(ana, colmado, await userId('luis@example.com'))).statusCode).toBe(204);
    const admin = await remove(ana, colmado, await userId('pedro@example.com'));
    expect(admin.statusCode).toBe(403);
    expect(admin.json().error.code).toBe('role_not_removable');
    expect((await remove(maria, colmado, await userId('pedro@example.com'))).statusCode).toBe(204);
  });

  it.each(['contributor', 'viewer', 'professional'] as const)('a %s cannot remove anyone', async (role) => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const pedro = await signedIn('pedro@example.com');
    const colmado = await createSpace(maria, 'business', 'Colmado La Esquina');
    await join(maria, colmado, 'luis@example.com', role, luis);
    await join(maria, colmado, 'pedro@example.com', 'viewer', pedro);

    const res = await remove(luis, colmado, await userId('pedro@example.com'));

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('forbidden');
  });

  it('an outsider cannot remove anyone, and cannot learn who is a member', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const outsider = await signedIn('pedro@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    await join(maria, casa, 'luis@example.com', 'viewer', luis);

    const member = await remove(outsider, casa, await userId('luis@example.com'));
    const stranger = await remove(outsider, casa, await userId('pedro@example.com'));

    expect(member.statusCode).toBe(403);
    expect(stranger.json()).toEqual(member.json());
  });

  it('a user who is not an active member of the space is not found', async () => {
    const maria = await signedIn('maria@example.com');
    await signedIn('luis@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const res = await remove(maria, casa, await userId('luis@example.com'));
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('member_not_found');
  });

  it('the members list tells the caller whom they may remove', async () => {
    const maria = await signedIn('maria@example.com');
    const ana = await signedIn('ana@example.com');
    const luis = await signedIn('luis@example.com');
    const colmado = await createSpace(maria, 'business', 'Colmado La Esquina');
    await join(maria, colmado, 'ana@example.com', 'administrator', ana);
    await join(maria, colmado, 'luis@example.com', 'contributor', luis);

    const asOwner = (await request('GET', `/v1/spaces/${colmado}/members`, undefined, maria)).json().members;
    const asAdmin = (await request('GET', `/v1/spaces/${colmado}/members`, undefined, ana)).json().members;
    const flags = (list: { email: string; canRemove: boolean }[]) => list.map((m) => [m.email, m.canRemove]);

    expect(flags(asOwner)).toEqual([
      ['maria@example.com', false],
      ['ana@example.com', true],
      ['luis@example.com', true],
    ]);
    expect(flags(asAdmin)).toEqual([
      ['maria@example.com', false],
      ['ana@example.com', false],
      ['luis@example.com', true],
    ]);
  });

  it('the matrix', () => {
    expect(canRemove('owner', 'administrator')).toBe(true);
    expect(canRemove('owner', 'owner')).toBe(false);
    expect(canRemove('administrator', 'administrator')).toBe(false);
    expect(canRemove('administrator', 'professional')).toBe(true);
    expect(canRemove('contributor', 'viewer')).toBe(false);
    expect(canRemove('support', 'viewer')).toBe(false);
  });

  it('the database refuses a removal without a date', async () => {
    const maria = await signedIn('maria@example.com');
    await createSpace(maria, 'household', 'Casa Peralta');
    await expect(
      t.db.update(memberships).set({ status: 'removed' }).where(eq(memberships.role, 'owner')),
    ).rejects.toThrow();
  });
});
