import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACTIONS, ASSISTANT_ACTIONS } from '../src/authz/permissions';
import { FakeAssistantModel, AssistantModel } from '../src/assistant/model';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { formatMoney } from '@ufe/shared';
import { sql } from 'drizzle-orm';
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
const freshKey = () => `assistant-test-${++keys}-0000`;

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





type View = { disclosure: { isAssistant: boolean; available: boolean; cannot: string[] }; figure: { key: string; value: string }; evidence: { ref: string; label: string; value: string; recordId: string | null }[]; outcome: string; explanation: { text: string; cited: string[] } | null; reason: string | null; interactionId: string };
const money = (minor: string) => formatMoney(minor, 'DOP', 'es');

async function person(email = 'persona@example.com') {
  const cookie = await signedIn(email);
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const ids = Object.fromEntries(((await request('GET', `/v1/spaces/${space}/accounts`, undefined, cookie)).json().accounts as { id: string; templateKey: string | null }[]).filter((a) => a.templateKey).map((a) => [a.templateKey, a.id])) as Record<string, string>;
  const entry = async (date: string, debit: string, credit: string, amountMinor: string, description = 'Movimiento') => {
    const res = await request('POST', `/v1/spaces/${space}/entries`, { date, description, lines: [{ accountId: debit, direction: 'debit', amountMinor }, { accountId: credit, direction: 'credit', amountMinor }] }, cookie, freshKey());
    if (res.statusCode !== 201) throw new Error(res.body);
  };
  await entry('2026-01-05', ids.bank!, ids.opening_balance!, '10000000', 'Saldo inicial');
  await entry('2026-10-01', ids.bank!, ids.other_income!, '5000000', 'Venta del carro viejo');
  const model = t.app.get(AssistantModel) as FakeAssistantModel;
  const explain = async (body: Record<string, unknown>, who = cookie) => {
    const res = await request('POST', `/v1/spaces/${space}/assistant/explanations`, { locale: 'es', ...body }, who);
    return { status: res.statusCode, view: res.json() as View };
  };
  const interactions = async () => (await t.db.execute(sql`select * from assistant_interactions where space_id = ${space} order by created_at`)).rows as Record<string, unknown>[];
  return { cookie, space, ids, entry, model, explain, interactions };
}

// The test clock reads 2026-11-14.
describe('US-132 a figure explained with the records behind it', () => {
  it('FR-316: the person is told it is an assistant, what it sees and what it cannot do', async () => {
    const p = await person();
    const about = (await request('GET', '/v1/assistant', undefined, p.cookie)).json().disclosure;
    expect(about).toMatchObject({ isAssistant: true, available: true });
    expect(about.sees.length).toBeGreaterThan(0);
    expect(about.cannot).toEqual(expect.arrayContaining(['post_or_change', 'compute_figures', 'send_or_approve']));
  });

  it('answers in plain words, citing the records — the figure itself is the product’s', async () => {
    const p = await person();
    p.model.reply({ explanation: `Tu patrimonio es ${money('15000000')}: lo que tienes en el banco [r3], sin deudas [r2].`, cited: ['r3', 'r2'] });
    const { status, view } = await p.explain({ figure: 'net_worth' });
    expect(status).toBe(200);
    expect(view).toMatchObject({ outcome: 'answered', reason: null, figure: { key: 'net_worth', value: money('15000000') }, disclosure: { isAssistant: true } });
    expect(view.explanation!.cited).toEqual(['r3', 'r2']);
    expect(view.evidence[2]).toMatchObject({ ref: 'r3', recordId: p.ids.bank, value: money('15000000') });
    // What the model was handed: the records, formatted — never a database, never a tool.
    const sent = p.model.requests.at(-1)!;
    expect(sent.user).toContain(`[r3] bank: ${money('15000000')}`);
    expect(sent.user).toContain(money('15000000'));
    expect(sent.system).toMatch(/Do not calculate/);
  });

  it('FR-315: a number the records do not contain is never shown — the answer is withheld, the figure stays the product’s', async () => {
    const p = await person();
    p.model.reply({ explanation: `Tienes ${money('99999900')} [r1].`, cited: ['r1'] });
    const { view } = await p.explain({ figure: 'net_worth' });
    expect(view).toMatchObject({ outcome: 'withheld', reason: 'ungrounded_number', explanation: null, figure: { value: money('15000000') } });
    // A total it worked out itself — even a right one — is not allowed either.
    p.model.reply({ explanation: `Junta ${money('10000000')} y ${money('5000000')}, que suman 2 partes [r3].`, cited: ['r3'] });
    expect((await p.explain({ figure: 'net_worth' })).view.reason).toBe('ungrounded_number');
  });

  it('FR-313: an answer without a citation, or citing a record it was not shown, is withheld', async () => {
    const p = await person();
    p.model.reply({ explanation: 'Es lo que tienes menos lo que debes.', cited: [] }, { explanation: 'Mira [r99].', cited: ['r99'] }, { explanation: 'Deberías ahorrar más [r1].', cited: ['r1'] }, { text: 'sin forma' });
    expect((await p.explain({ figure: 'net_worth' })).view.reason).toBe('uncited');
    expect((await p.explain({ figure: 'net_worth' })).view.reason).toBe('unknown_citation');
    expect((await p.explain({ figure: 'net_worth' })).view.reason).toBe('recommendation');
    expect((await p.explain({ figure: 'net_worth' })).view.reason).toBe('malformed');
  });

  it('a decline is reported as refused; no model is reported as unavailable — never a guess', async () => {
    const p = await person();
    p.model.reply({ kind: 'refused', model: 'fake-model', category: null });
    expect((await p.explain({ figure: 'liquidity' })).view).toMatchObject({ outcome: 'refused', explanation: null });
    expect((await p.explain({ figure: 'liquidity' })).view).toMatchObject({ outcome: 'unavailable', explanation: null, figure: { value: money('15000000') } });
  });

  it('explains an account’s balance from its lines, and resilience from its parts', async () => {
    const p = await person();
    p.model.reply({ explanation: `El saldo es ${money('15000000')} [r1], tras la venta [r2].`, cited: ['r1', 'r2'] });
    const acc = (await p.explain({ figure: 'account_balance', accountId: p.ids.bank })).view;
    expect(acc.outcome).toBe('answered');
    expect(acc.evidence.map((e) => e.label)).toEqual(expect.arrayContaining(['Venta del carro viejo', 'Saldo inicial']));
    const res = (await p.explain({ figure: 'resilience' })).view;
    expect(res.evidence.slice(0, 2).map((e) => e.label)).toEqual(['Dinero disponible', 'Compromisos de un mes']);
    expect((await p.explain({ figure: 'account_balance' })).status).toBe(400);
  });

  it('FR-310 / FR-071: it is handed only what the person may read', async () => {
    const p = await person();
    const other = await person('otra@example.com');
    expect((await p.explain({ figure: 'net_worth' }, other.cookie)).status).toBe(403);
    expect((await other.explain({ figure: 'account_balance', accountId: p.ids.bank })).status).toBe(404);
    expect(p.model.requests).toHaveLength(0);
  });

  it('FR-317: every interaction is recorded — what it was shown, what it said, how it ended — and kept as written', async () => {
    const p = await person();
    p.model.reply({ explanation: `Tienes ${money('15000000')} [r1].`, cited: ['r1'] }, { explanation: `Tienes ${money('1')} [r1].`, cited: ['r1'] });
    await p.explain({ figure: 'liquidity' });
    await p.explain({ figure: 'liquidity' });
    const rows = await p.interactions();
    expect(rows.map((r) => [r.kind, r.subject, r.outcome, r.reason])).toEqual([
      ['explain', 'liquidity', 'answered', null],
      ['explain', 'liquidity', 'withheld', 'ungrounded_number'],
    ]);
    expect(rows[0]).toMatchObject({ evidence_refs: ['r1'], cited_refs: ['r1'], model: 'fake-model' });
    expect(String(rows[0]!.request_hash)).toMatch(/^[0-9a-f]{64}$/);
    await expect(t.db.execute(sql`update assistant_interactions set outcome = 'answered' where id = ${rows[1]!.id}`)).rejects.toThrow();
  });
});

describe('E32 containment — architectural, not a prompt', () => {
  const dir = join(__dirname, '../src/assistant');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  const source = (f: string) => readFileSync(join(dir, f), 'utf8');

  it('AC-32.3 / FR-314: the assistant principal holds only reading — no write on any financial object', () => {
    expect(ASSISTANT_ACTIONS.every((a) => a.endsWith('.read'))).toBe(true);
    expect(ACTIONS.filter((a) => !a.endsWith('.read')).some((a) => ASSISTANT_ACTIONS.includes(a))).toBe(false);
  });

  it('FR-314: nothing under src/assistant writes, except its own interaction log', () => {
    for (const f of files) {
      const s = source(f);
      if (f === 'interaction-log.ts') {
        expect(s.match(/\.insert\(/g)).toHaveLength(1);
        expect(s).toContain('.insert(assistantInteractions)');
        continue;
      }
      // US-134: its drafts are its own table too — inserted, and marked converted or discarded; nothing else.
      if (f === 'drafts.service.ts') {
        expect(s.match(/\.(insert|update)\((\w+)\)/g)!.every((m) => m.endsWith('(assistantDrafts)'))).toBe(true);
        expect(s).not.toMatch(/\.delete\(|\binsert into\b|\bupdate \w+ set\b/i);
        continue;
      }
      expect(s).not.toMatch(/\.(insert|update|delete)\(|\binsert into\b|\bupdate \w+ set\b|\bdelete from\b/i);
    }
    // And it reaches the books only through services that read.
    const used = files.flatMap((f) => [...source(f).matchAll(/import \{([^}]+)\} from '\.\.\/(?!db\/schema)[^']+'/g)].flatMap((m) => m[1]!.split(',').map((x) => x.trim().split(' ')[0]!)));
    const services = used.filter((n) => /Service$/.test(n));
    expect([...new Set(services)].sort()).toEqual(['DrillDownService', 'GuidanceService', 'NetWorthService', 'PositionService', 'SpacesService']);
  });

  it('AC-32.4: no route asks the model to compute a figure — the only routes explain what the product computed', () => {
    const routes = files.flatMap((f) => [...source(f).matchAll(/@(Get|Post|Put|Patch|Delete)\('([^']*)'\)/g)].map((m) => `${m[1]} ${m[2]}`));
    expect(routes.sort()).toEqual([
      'Get assistant',
      'Get spaces/:id/assistant/drafts',
      'Post spaces/:id/assistant/drafts',
      'Post spaces/:id/assistant/drafts/:draftId/converted',
      'Post spaces/:id/assistant/drafts/:draftId/discard',
      'Post spaces/:id/assistant/explanations',
      'Post spaces/:id/assistant/rule-answers',
    ]);
    // The model is handed no tools: nothing it returns can act.
    expect(source('claude.model.ts')).not.toMatch(/tools\s*:/);
  });
});
