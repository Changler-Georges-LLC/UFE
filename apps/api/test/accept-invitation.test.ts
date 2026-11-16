import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { invitations, memberships, users } from '../src/db/schema';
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

async function signIn(email: string): Promise<string> {
  const res = await request('POST', '/v1/auth/session', { email, password: PASSWORD });
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

async function signedIn(email: string): Promise<string> {
  await request('POST', '/v1/auth/register', { email, password: PASSWORD });
  const job = [...t.mail.jobs].reverse().find((j) => j.kind === 'verify-email' && j.to === email);
  if (job?.kind !== 'verify-email') throw new Error('no verification email');
  await request('POST', '/v1/auth/verify', { token: new URL(job.verifyUrl).searchParams.get('token') });
  return signIn(email);
}

async function createSpace(cookie: string, kind: 'household' | 'business', name: string): Promise<string> {
  return (await request('POST', '/v1/spaces', { kind, name }, cookie)).json().space.id;
}

/** Invites and returns the token from the email the invitee would receive. */
async function invite(cookie: string, spaceId: string, email: string, role: string): Promise<string> {
  const res = await request('POST', `/v1/spaces/${spaceId}/invitations`, { email, role }, cookie);
  if (res.statusCode !== 201) throw new Error(`invite failed: ${res.body}`);
  const job = t.mail.jobs.at(-1);
  if (job?.kind !== 'space-invitation') throw new Error('no invitation email');
  return new URL(job.acceptUrl).searchParams.get('token')!;
}

const preview = (token: string) => request('POST', '/v1/invitations/preview', { token });
const accept = (token: string, cookie?: string) => request('POST', '/v1/invitations/accept', { token }, cookie);
const decline = (token: string) => request('POST', '/v1/invitations/decline', { token });

async function spaceIds(cookie: string): Promise<string[]> {
  return (await request('GET', '/v1/spaces', undefined, cookie)).json().spaces.map((s: { id: string }) => s.id);
}

describe('US-008 see an invitation before choosing', () => {
  it('shows who invited, to what and with which role', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const token = await invite(maria, casa, 'luis@example.com', 'contributor');

    const res = await preview(token);

    expect(res.statusCode).toBe(200);
    expect(res.json().invitation).toEqual({
      email: 'luis@example.com',
      role: 'contributor',
      spaceKind: 'household',
      spaceName: 'Casa Peralta',
      inviterEmail: 'maria@example.com',
      expiresAt: new Date(t.clock.now().getTime() + 7 * DAY).toISOString(),
      state: 'pending',
    });
  });

  it('reports an expired invitation as expired', async () => {
    const maria = await signedIn('maria@example.com');
    const token = await invite(maria, await createSpace(maria, 'household', 'Casa'), 'luis@example.com', 'viewer');
    t.clock.advance(7 * DAY);
    expect((await preview(token)).json().invitation.state).toBe('expired');
  });

  it('refuses an unknown link', async () => {
    const res = await preview('x'.repeat(43));
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('invitation_invalid');
  });
});

describe('US-008 accept an invitation', () => {
  it('creates the membership with the invited role and opens the space', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const token = await invite(maria, casa, 'luis@example.com', 'contributor');
    const luis = await signedIn('luis@example.com');

    const res = await accept(token, luis);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ spaceId: casa, role: 'contributor' });
    expect((await request('GET', `/v1/spaces/${casa}`, undefined, luis)).json().space).toMatchObject({
      id: casa,
      role: 'contributor',
    });
    // The space they just joined becomes the one they are working in.
    expect((await request('GET', '/v1/auth/session', undefined, luis)).json().activeSpaceId).toBe(casa);
    const [row] = await t.db.select().from(invitations);
    expect(row).toMatchObject({ status: 'accepted', respondedAt: t.clock.now() });
  });

  it('AC-01.6: after accepting, only the granted spaces appear and no others are enumerable', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const colmado = await createSpace(maria, 'business', 'Colmado La Esquina');
    const token = await invite(maria, casa, 'luis@example.com', 'viewer');
    await accept(token, await signedIn('luis@example.com'));

    const luis = await signIn('luis@example.com');
    const list = (await request('GET', '/v1/spaces', undefined, luis)).json().spaces;

    // Their own personal space first, even though the household is older than their account.
    expect(list.map((s: { kind: string; id: string }) => s.kind)).toEqual(['personal', 'household']);
    expect(list.map((s: { id: string }) => s.id)).toContain(casa);
    expect(list.map((s: { id: string }) => s.id)).not.toContain(colmado);
    expect((await request('GET', `/v1/spaces/${colmado}`, undefined, luis)).statusCode).toBe(403);
    const mariasPersonal = (await request('GET', '/v1/spaces', undefined, maria))
      .json()
      .spaces.find((s: { kind: string }) => s.kind === 'personal').id;
    expect((await request('GET', `/v1/spaces/${mariasPersonal}`, undefined, luis)).statusCode).toBe(403);
  });

  it('lists the member’s own personal space first, even when the joined space is older', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const token = await invite(maria, casa, 'luis@example.com', 'viewer');
    t.clock.advance(DAY);
    const luis = await signedIn('luis@example.com');
    t.clock.advance(DAY);
    await accept(token, luis);

    const kinds = (await request('GET', '/v1/spaces', undefined, luis)).json().spaces.map((s: { kind: string }) => s.kind);

    expect(kinds).toEqual(['personal', 'household']);
  });

  it('a new account can accept once it has signed up with the invited email', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const token = await invite(maria, casa, 'nueva@example.com', 'viewer');

    const nueva = await signedIn('nueva@example.com');

    expect((await accept(token, nueva)).statusCode).toBe(200);
    expect(await spaceIds(nueva)).toContain(casa);
  });

  it('requires being signed in', async () => {
    const maria = await signedIn('maria@example.com');
    const token = await invite(maria, await createSpace(maria, 'household', 'Casa'), 'luis@example.com', 'viewer');
    const res = await accept(token);
    expect(res.statusCode).toBe(401);
    expect(await t.db.select().from(memberships).where(eq(memberships.role, 'viewer'))).toHaveLength(0);
  });

  it('only the invited email can accept, even holding the link', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const token = await invite(maria, casa, 'luis@example.com', 'administrator');
    const pedro = await signedIn('pedro@example.com');

    const res = await accept(token, pedro);

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('invitation_email_mismatch');
    expect(await spaceIds(pedro)).not.toContain(casa);
    expect((await preview(token)).json().invitation.state).toBe('pending');
  });

  it('an invitation is accepted once', async () => {
    const maria = await signedIn('maria@example.com');
    const token = await invite(maria, await createSpace(maria, 'household', 'Casa'), 'luis@example.com', 'viewer');
    const luis = await signedIn('luis@example.com');
    await accept(token, luis);

    const again = await accept(token, luis);

    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatchObject({ code: 'invitation_already_answered', details: { state: 'accepted' } });
  });

  it('an expired invitation cannot be accepted', async () => {
    const maria = await signedIn('maria@example.com');
    const token = await invite(maria, await createSpace(maria, 'household', 'Casa'), 'luis@example.com', 'viewer');
    const luis = await signedIn('luis@example.com');
    t.clock.advance(7 * DAY);

    const res = await accept(token, luis);

    expect(res.statusCode).toBe(410);
    expect(res.json().error.code).toBe('invitation_expired');
  });

  it('a cancelled invitation cannot be accepted', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa');
    const token = await invite(maria, casa, 'luis@example.com', 'viewer');
    const [row] = await t.db.select().from(invitations);
    await request('DELETE', `/v1/spaces/${casa}/invitations/${row!.id}`, undefined, maria);

    const res = await accept(token, await signedIn('luis@example.com'));

    expect(res.statusCode).toBe(410);
    expect(res.json().error.code).toBe('invitation_revoked');
  });

  it('the link from an earlier email stops working once the invitation is refreshed', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa');
    const first = await invite(maria, casa, 'luis@example.com', 'viewer');
    const second = await invite(maria, casa, 'luis@example.com', 'contributor');
    const luis = await signedIn('luis@example.com');

    expect((await accept(first, luis)).json().error.code).toBe('invitation_invalid');
    expect((await accept(second, luis)).json()).toEqual({ spaceId: casa, role: 'contributor' });
  });

  it('a former member comes back with the newly invited role', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa');
    const luis = await signedIn('luis@example.com');
    await accept(await invite(maria, casa, 'luis@example.com', 'administrator'), luis);
    const [user] = await t.db.select().from(users).where(eq(users.email, 'luis@example.com'));
    await t.db
      .update(memberships)
      .set({ status: 'removed', removedAt: t.clock.now() })
      .where(and(eq(memberships.spaceId, casa), eq(memberships.userId, user!.id)));

    await accept(await invite(maria, casa, 'luis@example.com', 'viewer'), luis);

    const rows = await t.db
      .select()
      .from(memberships)
      .where(and(eq(memberships.spaceId, casa), eq(memberships.userId, user!.id)));
    expect(rows).toEqual([expect.objectContaining({ status: 'active', role: 'viewer' })]);
  });
});

describe('US-008 decline an invitation', () => {
  it('records the answer and grants nothing, without needing an account', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa Peralta');
    const token = await invite(maria, casa, 'luis@example.com', 'viewer');

    const res = await decline(token);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'declined' });
    expect((await preview(token)).json().invitation.state).toBe('declined');
    expect(await t.db.select().from(memberships).where(eq(memberships.spaceId, casa))).toHaveLength(1);
  });

  it('a declined invitation cannot then be accepted', async () => {
    const maria = await signedIn('maria@example.com');
    const token = await invite(maria, await createSpace(maria, 'household', 'Casa'), 'luis@example.com', 'viewer');
    await decline(token);
    const res = await accept(token, await signedIn('luis@example.com'));
    expect(res.statusCode).toBe(409);
    expect(res.json().error.details).toEqual({ state: 'declined' });
  });

  it('the owner can invite again after a decline', async () => {
    const maria = await signedIn('maria@example.com');
    const casa = await createSpace(maria, 'household', 'Casa');
    await decline(await invite(maria, casa, 'luis@example.com', 'viewer'));
    const token = await invite(maria, casa, 'luis@example.com', 'viewer');
    expect((await preview(token)).json().invitation.state).toBe('pending');
  });
});
