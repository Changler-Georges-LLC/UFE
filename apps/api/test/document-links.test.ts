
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

let keys = 0;
const freshKey = () => `links-test-${++keys}-0000`;

function request(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown, cookie?: string, headers: Record<string, string> = {}) {
  return t.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...headers },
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

async function setup(email = 'marta@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const ids: Record<string, string> = Object.fromEntries(
    ((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string }[]).map(
      (a) => [a.templateKey, a.id],
    ),
  );
  const post = (path: string, body: unknown) =>
    request('POST', `/v1/spaces/${space}/${path}`, body, cookie, { 'idempotency-key': freshKey() });
  return { cookie, space, ids, post };
}


const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('poliza-png')]);
const PDF = Buffer.from('%PDF-1.7\n% titulo de propiedad\n%%EOF');

const run = () => request('POST', '/v1/internal/reminders/run', undefined, undefined, { 'x-internal-token': TOKEN });
const expiryMails = () => t.mail.jobs.filter((j) => j.kind === 'documents-expiring');

function upload(url: string, cookie: string, bytes: Buffer, type: string, filename: string, extra: Record<string, string> = {}) {
  return t.app.inject({
    method: 'POST',
    url,
    payload: bytes,
    headers: { cookie: `${SESSION_COOKIE}=${cookie}`, 'content-type': type, 'x-filename': encodeURIComponent(filename), ...extra },
  });
}

async function linked() {
  const s = await setup();
  const obligation = (await s.post('obligations', { kind: 'recurring_bill', payee: 'Seguro del carro', amountMinor: '450000', cadence: 'monthly', dayOfMonth: 20, startsOn: '2026-11-20' })).json().obligation.id as string;
  const asset = (await s.post('assets', { description: 'Toyota Hilux 2019', category: 'vehicle', acquiredOn: '2024-03-01' })).json().asset.id as string;
  const base = `/v1/spaces/${s.space}`;
  const policy = (
    await upload(`${base}/obligations/${obligation}/attachments`, s.cookie, PNG, 'image/png', 'poliza.png', { 'x-label': encodeURIComponent('Póliza'), 'x-expires-on': '2026-11-30' })
  ).json().attachment;
  const title = (await upload(`${base}/assets/${asset}/attachments`, s.cookie, PDF, 'application/pdf', 'titulo.pdf', { 'x-label': encodeURIComponent('Matrícula') })).json().attachment;
  return { ...s, base, obligation, asset, policy, title };
}

// The test clock reads 2026-11-14.
describe('US-064 a document found by what it relates to', () => {
  it('FR-125: linked to an obligation or an asset, and found by that link', async () => {
    const l = await linked();
    expect(l.policy).toMatchObject({ target: { kind: 'obligation', id: l.obligation, label: 'Seguro del carro' }, label: 'Póliza', expiresOn: '2026-11-30' });
    expect(l.title).toMatchObject({ target: { kind: 'asset', id: l.asset, label: 'Toyota Hilux 2019', date: '2024-03-01' }, expiresOn: null });
    expect((await request('GET', `${l.base}/obligations/${l.obligation}/attachments`, undefined, l.cookie)).json().attachments.map((a: { id: string }) => a.id)).toEqual([l.policy.id]);
    expect((await request('GET', `${l.base}/assets/${l.asset}/attachments`, undefined, l.cookie)).json().attachments.map((a: { id: string }) => a.id)).toEqual([l.title.id]);
    expect((await request('GET', `${l.base}/assets/00000000-0000-4000-8000-000000000000/attachments`, undefined, l.cookie)).json().error.code).toBe('asset_not_found');
    // The file is one request away, as from an entry.
    expect((await request('GET', `${l.base}/attachments/${l.title.id}/versions/1/file`, undefined, l.cookie)).rawPayload.equals(PDF)).toBe(true);
  });

  it('US-064: the library finds a document by kind of link and by words — its name, its label, or what it is attached to', async () => {
    const l = await linked();
    const entry = (await l.post('entries', { date: '2026-11-10', description: 'Mantenimiento Hilux', lines: [{ accountId: l.ids.other_expense, direction: 'debit', amountMinor: '300000' }, { accountId: l.ids.cash, direction: 'credit', amountMinor: '300000' }] })).json().entry.id;
    await upload(`${l.base}/entries/${entry}/attachments`, l.cookie, Buffer.concat([PNG, Buffer.from('taller')]), 'image/png', 'factura-taller.png');
    const search = async (query: string) =>
      ((await request('GET', `${l.base}/documents${query}`, undefined, l.cookie)).json().documents as { target: { kind: string; label: string } }[]).map((d) => `${d.target.kind}:${d.target.label}`);
    expect((await search('')).sort()).toEqual(['asset:Toyota Hilux 2019', 'entry:Mantenimiento Hilux', 'obligation:Seguro del carro']);
    expect(await search('?kind=asset')).toEqual(['asset:Toyota Hilux 2019']);
    expect((await search('?q=hilux')).sort()).toEqual(['asset:Toyota Hilux 2019', 'entry:Mantenimiento Hilux']);
    expect(await search('?q=p%C3%B3liza')).toEqual(['obligation:Seguro del carro']);
    expect(await search('?q=taller')).toEqual(['entry:Mantenimiento Hilux']);
    expect(await search('?q=%25')).toEqual([]);
  });

  it('FR-126: an expiry date can be set or cleared, and what expires soon is listed', async () => {
    const l = await linked();
    const edited = (await request('PATCH', `${l.base}/attachments/${l.title.id}`, { expiresOn: '2027-03-01', label: 'Matrícula Hilux' }, l.cookie)).json().attachment;
    expect(edited).toMatchObject({ expiresOn: '2027-03-01', label: 'Matrícula Hilux' });
    // Only what expires within the next weeks (or just did) is "expiring".
    expect(((await request('GET', `${l.base}/documents/expiring`, undefined, l.cookie)).json().documents as { id: string }[]).map((d) => d.id)).toEqual([l.policy.id]);
    expect((await request('PATCH', `${l.base}/attachments/${l.policy.id}`, { expiresOn: null }, l.cookie)).json().attachment.expiresOn).toBeNull();
    expect((await request('GET', `${l.base}/documents/expiring`, undefined, l.cookie)).json().documents).toEqual([]);
    expect((await upload(`${l.base}/assets/${l.asset}/attachments`, l.cookie, PNG, 'image/png', 'x.png', { 'x-expires-on': 'mañana' })).json().error.code).toBe('expires_on_invalid');
  });

  it('FR-126: a reminder before it expires — once while it is coming, once if it lapses, in the reader’s language', async () => {
    const l = await linked();
    await upload(`${l.base}/assets/${l.asset}/attachments`, l.cookie, Buffer.concat([PDF, Buffer.from('licencia')]), 'application/pdf', 'licencia.pdf', { 'x-label': encodeURIComponent('Licencia'), 'x-expires-on': '2026-11-10' });
    await run();
    expect(expiryMails()).toHaveLength(1);
    const mail = expiryMails()[0]!;
    if (mail.kind !== 'documents-expiring') throw new Error('wrong kind');
    expect(mail).toMatchObject({ to: 'marta@example.com', locale: 'es', spaceLabel: 'Personal' });
    expect(mail.items).toEqual([
      { label: 'Licencia', target: 'Toyota Hilux 2019', expiresOn: '2026-11-10', when: 'late' },
      { label: 'Póliza', target: 'Seguro del carro', expiresOn: '2026-11-30', when: 'soon' },
    ]);
    expect(mail.url).toMatch(/\/documentos$/);
    // The next morning, nothing new.
    await run();
    expect(expiryMails()).toHaveLength(1);
  });

  it('US-033: a document on a private entry stays out of the library and the reminders of others', async () => {
    const ana = await signedIn('ana@example.com');
    const casa: string = (await request('POST', '/v1/spaces', { kind: 'household', name: 'Casa' }, ana)).json().space.id;
    const pedro = await signedIn('pedro@example.com');
    await request('POST', `/v1/spaces/${casa}/invitations`, { email: 'pedro@example.com', role: 'administrator' }, ana);
    const job = t.mail.jobs.at(-1);
    if (job?.kind !== 'space-invitation') throw new Error('no invitation');
    await request('POST', '/v1/invitations/accept', { token: new URL(job.acceptUrl).searchParams.get('token') }, pedro);
    const wallet = (await request('POST', `/v1/spaces/${casa}/accounts`, { kind: 'cash', name: 'Mi cartera', openingBalanceMinor: '100000', openingDate: '2026-11-01' }, ana, { 'idempotency-key': freshKey() })).json().account.id;
    const accounts = (await request('GET', `/v1/spaces/${casa}/accounts`, undefined, ana)).json().accounts as { id: string; templateKey: string | null }[];
    const food = accounts.find((x) => x.templateKey === 'food')!.id;
    const entry = (await request('POST', `/v1/spaces/${casa}/entries`, { date: '2026-11-05', description: 'Regalo privado', lines: [{ accountId: food, direction: 'debit', amountMinor: '20000' }, { accountId: wallet, direction: 'credit', amountMinor: '20000' }] }, ana, { 'idempotency-key': freshKey() })).json().entry.id;
    await upload(`/v1/spaces/${casa}/entries/${entry}/attachments`, ana, PNG, 'image/png', 'garantia.png', { 'x-expires-on': '2026-11-20' });
    expect((await request('GET', `/v1/spaces/${casa}/documents`, undefined, ana)).json().documents).toHaveLength(1);
    expect((await request('GET', `/v1/spaces/${casa}/documents`, undefined, pedro)).json().documents).toEqual([]);
    expect((await request('GET', `/v1/spaces/${casa}/documents/expiring`, undefined, pedro)).json().documents).toEqual([]);
    await run();
    expect(expiryMails().map((m) => m.to)).toEqual(['ana@example.com']);
  });
});
