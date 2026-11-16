import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { can, invitableRoles } from '../src/authz/permissions';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { invitations, memberships, Role, users } from '../src/db/schema';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';
const DAY = 86_400_000;

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

function request(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown, cookie?: string) {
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

async function createSpace(cookie: string, kind: 'household' | 'business', name: string): Promise<string> {
  return (await request('POST', '/v1/spaces', { kind, name }, cookie)).json().space.id;
}

async function personalId(cookie: string): Promise<string> {
  const list = (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces;
  return list.find((s: { kind: string }) => s.kind === 'personal').id;
}

const invite = (cookie: string, spaceId: string, email: string, role: string) =>
  request('POST', `/v1/spaces/${spaceId}/invitations`, { email, role }, cookie);

/** Acceptance is US-008; until then tests place members directly. */
async function addMember(email: string, spaceId: string, role: Role) {
  const [user] = await t.db.select().from(users).where(eq(users.email, email));
  await t.db.insert(memberships).values({ spaceId, userId: user!.id, role, createdAt: t.clock.now() });
}

describe('US-007 invite a member with a specific role', () => {
  it('FR-007: creates a pending invitation bound to the email and emails a link', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');

    const res = await invite(maria, casa, ' Luis@Example.com ', 'contributor');

    expect(res.statusCode).toBe(201);
    expect(res.json().invitation).toMatchObject({
      email: 'luis@example.com',
      role: 'contributor',
      status: 'pending',
      expiresAt: new Date(t.clock.now().getTime() + 7 * DAY).toISOString(),
    });
    const mail = t.mail.jobs.at(-1);
    expect(mail).toMatchObject({
      kind: 'space-invitation',
      to: 'luis@example.com',
      inviterEmail: 'maria@example.com',
      spaceKind: 'household',
      spaceName: 'Casa Peralta',
      role: 'contributor',
    });
    expect(mail?.kind === 'space-invitation' && mail.acceptUrl).toMatch(/^https:\/\/app\.ufe\.test\/invitacion\?token=/);
  });

  it('FR-007: an invitation grants nothing until accepted', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');

    await invite(maria, casa, 'luis@example.com', 'administrator');

    const his = (await request('GET', '/v1/spaces', undefined, luis)).json().spaces;
    expect(his.map((s: { id: string }) => s.id)).not.toContain(casa);
    expect((await request('GET', `/v1/spaces/${casa}`, undefined, luis)).statusCode).toBe(403);
    expect(await t.db.select().from(memberships).where(eq(memberships.spaceId, casa))).toHaveLength(1);
  });

  it('stores only a hash of the link token', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    await invite(maria, casa, 'luis@example.com', 'viewer');
    const mail = t.mail.jobs.at(-1);
    const token = mail?.kind === 'space-invitation' ? new URL(mail.acceptUrl).searchParams.get('token')! : '';
    const [row] = await t.db.select().from(invitations);
    expect(row?.tokenHash).not.toBe(token);
    expect(row?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('works for someone who has no account yet', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const res = await invite(maria, casa, 'nueva@example.com', 'viewer');
    expect(res.statusCode).toBe(201);
    expect(t.mail.jobs.at(-1)).toMatchObject({ kind: 'space-invitation', to: 'nueva@example.com', locale: 'es' });
  });

  it('writes to an existing account in that person’s own language', async () => {
    await request('POST', '/v1/auth/register', { email: 'jean@example.com', password: PASSWORD, locale: 'fr' });
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    await invite(maria, casa, 'jean@example.com', 'viewer');
    expect(t.mail.jobs.at(-1)).toMatchObject({ kind: 'space-invitation', locale: 'fr' });
  });

  it('inviting the same person again refreshes the one open invitation', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    await invite(maria, casa, 'luis@example.com', 'viewer');
    t.clock.advance(DAY);

    const again = await invite(maria, casa, 'luis@example.com', 'contributor');

    expect(again.statusCode).toBe(201);
    const open = await t.db
      .select()
      .from(invitations)
      .where(and(eq(invitations.spaceId, casa), eq(invitations.status, 'pending')));
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ role: 'contributor' });
    expect(open[0]!.expiresAt.getTime()).toBe(t.clock.now().getTime() + 7 * DAY);
  });

  it('refuses to invite someone who is already a member', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const self = await invite(maria, casa, 'maria@example.com', 'viewer');
    expect(self.statusCode).toBe(409);
    expect(self.json().error.code).toBe('already_member');
  });

  it('a personal space can never be shared', async () => {
    const maria = await signedIn('maria@example.com');
    const res = await invite(maria, await personalId(maria), 'luis@example.com', 'viewer');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('personal_space_not_shareable');
    expect(await t.db.select().from(invitations)).toHaveLength(0);
  });

  it('the professional seat exists only in a business space', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const colmado = await createSpace(maria, 'business', 'Colmado La Esquina');

    const household = await invite(maria, casa, 'pro@example.com', 'professional');
    expect(household.statusCode).toBe(403);
    expect(household.json().error).toMatchObject({
      code: 'role_not_assignable',
      details: { assignable: ['administrator', 'contributor', 'viewer'] },
    });
    expect((await invite(maria, colmado, 'pro@example.com', 'professional')).statusCode).toBe(201);
  });

  it.each(['owner', 'support', 'superuser'])('refuses the %s role as invalid input', async (role) => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const res = await invite(maria, casa, 'luis@example.com', role);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_failed');
  });

  it('an administrator can invite, but cannot create another administrator', async () => {
    const maria = await signedIn('maria@example.com');
    const ana = await signedIn('ana@example.com');
    const colmado = await createSpace(maria, 'business', 'Colmado La Esquina');
    await addMember('ana@example.com', colmado, 'administrator');

    expect((await invite(ana, colmado, 'luis@example.com', 'contributor')).statusCode).toBe(201);
    const admin = await invite(ana, colmado, 'pedro@example.com', 'administrator');
    expect(admin.statusCode).toBe(403);
    expect(admin.json().error.code).toBe('role_not_assignable');
  });

  it.each(['contributor', 'viewer', 'professional'] as const)('a %s cannot invite anyone', async (role) => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const colmado = await createSpace(maria, 'business', 'Colmado La Esquina');
    await addMember('luis@example.com', colmado, role);

    const res = await invite(luis, colmado, 'pedro@example.com', 'viewer');

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('forbidden');
    expect(await t.db.select().from(invitations)).toHaveLength(0);
  });

  it('AC-01.4: someone outside the space cannot invite into it', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const res = await invite(luis, casa, 'pedro@example.com', 'viewer');
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('forbidden');
  });

  it('requires a signed-in user', async () => {
    const res = await request('POST', '/v1/spaces/6f1c1f5e-2b51-4c35-9a3e-5d1f0a7c9b10/invitations', {
      email: 'luis@example.com',
      role: 'viewer',
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('managing invitations', () => {
  it('lists open invitations, leaving out expired ones', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    await invite(maria, casa, 'luis@example.com', 'viewer');
    t.clock.advance(6 * DAY);
    await invite(maria, casa, 'ana@example.com', 'contributor');
    t.clock.advance(1 * DAY);

    const res = await request('GET', `/v1/spaces/${casa}/invitations`, undefined, maria);

    expect(res.statusCode).toBe(200);
    expect(res.json().invitations.map((i: { email: string }) => i.email)).toEqual(['ana@example.com']);
  });

  it('revokes an open invitation', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const id = (await invite(maria, casa, 'luis@example.com', 'viewer')).json().invitation.id;

    const res = await request('DELETE', `/v1/spaces/${casa}/invitations/${id}`, undefined, maria);

    expect(res.statusCode).toBe(204);
    const [row] = await t.db.select().from(invitations).where(eq(invitations.id, id));
    expect(row).toMatchObject({ status: 'revoked' });
    expect((await request('GET', `/v1/spaces/${casa}/invitations`, undefined, maria)).json().invitations).toEqual([]);
    expect((await request('DELETE', `/v1/spaces/${casa}/invitations/${id}`, undefined, maria)).statusCode).toBe(404);
  });

  it('an invitation from one space cannot be revoked through another', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const colmado = await createSpace(maria, 'business', 'Colmado La Esquina');
    const id = (await invite(maria, casa, 'luis@example.com', 'viewer')).json().invitation.id;
    expect((await request('DELETE', `/v1/spaces/${colmado}/invitations/${id}`, undefined, maria)).statusCode).toBe(404);
  });

  it('lists the members with their roles for owners and administrators only', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    await addMember('luis@example.com', casa, 'viewer');

    const res = await request('GET', `/v1/spaces/${casa}/members`, undefined, maria);
    expect(res.json().members.map((m: { email: string; role: string }) => [m.email, m.role])).toEqual([
      ['maria@example.com', 'owner'],
      ['luis@example.com', 'viewer'],
    ]);
    expect((await request('GET', `/v1/spaces/${casa}/members`, undefined, luis)).statusCode).toBe(403);
  });
});

describe('what the client is told it may do', () => {
  it('the owner of a business sees every assignable role', async () => {
    const maria = await signedIn('maria@example.com');
    const colmado = await createSpace(maria, 'business', 'Colmado La Esquina');
    const res = await request('GET', `/v1/spaces/${colmado}`, undefined, maria);
    expect(res.json().permissions).toEqual({
      canInvite: true,
      canPost: true,
      canManageAccounts: true,
      canAddAccounts: true,
      assignableRoles: ['administrator', 'contributor', 'viewer', 'professional'],
    });
  });

  it('a personal space offers no invitations', async () => {
    const maria = await signedIn('maria@example.com');
    const res = await request('GET', `/v1/spaces/${await personalId(maria)}`, undefined, maria);
    expect(res.json().permissions).toEqual({ canInvite: false, canPost: true, canManageAccounts: true, canAddAccounts: true, assignableRoles: [] });
  });

  it('a viewer is offered nothing', async () => {
    const maria = await signedIn('maria@example.com');
    const luis = await signedIn('luis@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    await addMember('luis@example.com', casa, 'viewer');
    const res = await request('GET', `/v1/spaces/${casa}`, undefined, luis);
    expect(res.json().permissions).toEqual({ canInvite: false, canPost: false, canManageAccounts: false, canAddAccounts: false, assignableRoles: [] });
  });
});

describe('FR-008 the permission matrix', () => {
  it('only owners and administrators can invite', () => {
    const roles: Role[] = ['owner', 'administrator', 'contributor', 'viewer', 'professional', 'support'];
    expect(roles.filter((r) => can(r, 'space.invite'))).toEqual(['owner', 'administrator']);
  });

  it('support holds no space permission by role alone', () => {
    expect(can('support', 'space.read')).toBe(false);
  });

  it('knows which roles each kind of space can grant', () => {
    expect(invitableRoles('owner', 'personal')).toEqual([]);
    expect(invitableRoles('owner', 'household')).toEqual(['administrator', 'contributor', 'viewer']);
    expect(invitableRoles('owner', 'business')).toEqual(['administrator', 'contributor', 'viewer', 'professional']);
    expect(invitableRoles('administrator', 'business')).toEqual(['contributor', 'viewer', 'professional']);
    expect(invitableRoles('viewer', 'business')).toEqual([]);
  });
});
