import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeAssistantModel, AssistantModel } from '../src/assistant/model';
import { SESSION_COOKIE } from '../src/auth/session.service';
import { OFFICIAL_CHANNELS } from '@ufe/shared';
import { sql } from 'drizzle-orm';
import { createTestApp, TestApp } from './test-app';

const PASSWORD = 'clave-segura-2026';

let t: TestApp;

beforeEach(async () => {
  t = await createTestApp({ INTERNAL_TOKEN: TOKEN });
});
afterEach(async () => {
  await t.close();
});

let keys = 0;
const freshKey = () => `rules-test-${++keys}-0000`;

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






const TOKEN = 'internal-test-token-0123456789';
const internal = { 'x-internal-token': TOKEN };
type Answer = { outcome: string; topic: string; answer: { text: string; sources: { ref: string; slug: string; reviewer: { name: string }; sources: unknown[] }[] } | null; refusal: { reason: string; channels: { name: string; url: string }[] } | null; disclosure: { isAssistant: boolean } };

async function asker() {
  const cookie = await signedIn('pregunta@example.com');
  const space: string = (await request('GET', '/v1/auth/session', undefined, cookie)).json().activeSpaceId;
  const model = t.app.get(AssistantModel) as FakeAssistantModel;
  const who = { cookie };
  const ask = async (question: string): Promise<Answer> => {
    const res = await t.app.inject({ method: 'POST', url: `/v1/spaces/${space}/assistant/rule-answers`, payload: { question, locale: 'es' }, headers: { cookie: `${SESSION_COOKIE}=${who.cookie}` } });
    if (res.statusCode !== 200) throw new Error(res.body);
    return res.json();
  };
  /** Test data only: a seeded article published with a placeholder reviewer, never a real one. */
  const publish = async (slug: string, reviewDue = '2027-05-10') => {
    const g = ((await t.app.inject({ method: 'GET', url: '/v1/internal/guidance', headers: internal })).json().guidance as { id: string; slug: string }[]).find((x) => x.slug === slug)!;
    const res = await t.app.inject({ method: 'POST', url: `/v1/internal/guidance/${g.id}/publish`, payload: { reviewerName: 'Revisor de prueba', reviewerRole: 'Solo para pruebas', verifiedOn: '2026-11-10', reviewDue }, headers: internal });
    if (res.statusCode !== 200) throw new Error(res.body);
  };
  const signInAgain = async () => {
    const res = await request('POST', '/v1/auth/session', { email: 'pregunta@example.com', password: PASSWORD });
    who.cookie = res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  };
  return { cookie, space, model, ask, publish, signInAgain };
}

const good = { refuse: false, answer: 'Según la guía, si tienes personas empleadas hay que registrarlas y pagar sus aportes a la Seguridad Social [s1].', cited: ['s1'], topic: 'contributions' };

// The test clock reads 2026-11-14.
describe('US-133 a rule question: cited, or honestly refused', () => {
  it('AC-32.2: with no reviewed source at all, it refuses and links the official channel — whatever the model says', async () => {
    const a = await asker();
    a.model.reply(good);
    const r = await a.ask('¿Tengo que pagar la TSS por mi empleada?');
    expect(r).toMatchObject({ outcome: 'refused', answer: null, topic: 'contributions', refusal: { reason: 'no_source', channels: OFFICIAL_CHANNELS.contributions }, disclosure: { isAssistant: true } });
  });

  it('answers from a reviewed, current article — cited, with its reviewer, date and sources', async () => {
    const a = await asker();
    await a.publish('aportes-seguridad-social');
    a.model.reply(good);
    const r = await a.ask('¿Tengo que pagar la TSS por mi empleada?');
    expect(r.outcome).toBe('answered');
    expect(r.answer!.sources).toEqual([expect.objectContaining({ ref: 's1', slug: 'aportes-seguridad-social', reviewer: expect.objectContaining({ name: 'Revisor de prueba' }) })]);
    expect(r.answer!.sources[0]!.sources.length).toBeGreaterThan(0);
    expect(a.model.requests.at(-1)!.user).toContain('[s1]');
  });

  it('refuses when the sources do not answer it, and when the only source is past its review date', async () => {
    const a = await asker();
    await a.publish('aportes-seguridad-social', '2026-11-20');
    a.model.reply({ refuse: true, answer: '', cited: [], topic: 'invoicing' });
    expect((await a.ask('¿Cuándo vence mi secuencia de comprobantes?')).refusal).toMatchObject({ reason: 'not_in_sources', channels: OFFICIAL_CHANNELS.invoicing });
    t.clock.advance(10 * 86_400_000);
    await a.signInAgain();
    // Past its review date the article is not a source any more (AC-15.2): nothing to cite, so it refuses.
    a.model.reply(good);
    expect((await a.ask('¿Tengo que pagar la TSS por mi empleada?')).refusal).toMatchObject({ reason: 'no_source' });
  });

  it('FR-313: an uncited answer, an invented citation, a number its source lacks, or advice is turned into a refusal', async () => {
    const a = await asker();
    await a.publish('aportes-seguridad-social');
    a.model.reply(
      { ...good, cited: [] },
      { ...good, cited: ['s7'], answer: 'Mira [s7].' },
      { ...good, answer: 'Pagas el 21 por ciento antes del día 3 [s1].' },
      { ...good, answer: 'Te recomendamos registrarla [s1].' },
      { kind: 'refused', model: 'fake-model', category: null },
    );
    const reasons = [];
    for (let i = 0; i < 5; i++) {
      const r = await a.ask('¿Qué pago por mi empleada?');
      expect(r.answer).toBeNull();
      expect(r.refusal!.channels.length).toBeGreaterThan(0);
      reasons.push(r.refusal!.reason);
    }
    expect(reasons).toEqual(['uncited', 'unknown_citation', 'ungrounded_number', 'recommendation', 'declined']);
    // No model at all: refused, with every official channel.
    expect((await a.ask('¿Qué pago por mi empleada?')).refusal).toMatchObject({ reason: 'no_scripted_reply', channels: OFFICIAL_CHANNELS.other });
  });

  it('AC-32.5: over 500 questions, every answer cites a reviewed source or refuses — none is uncited', async () => {
    const a = await asker();
    await a.publish('aportes-seguridad-social');
    await a.publish('inscripcion-rnc');
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const shapes = [
      () => good,
      () => ({ ...good, cited: ['s1', 's2'] }),
      () => ({ ...good, cited: [] }),
      () => ({ ...good, cited: ['s9'] }),
      () => ({ refuse: true, answer: '', cited: [], topic: 'other' }),
      () => ({ ...good, answer: 'Son 42 días [s2].', cited: ['s2'] }),
      () => ({ answer: 'sin forma' }),
      () => ({ kind: 'refused', model: 'fake-model', category: 'other' }),
    ];
    const counts = { answered: 0, refused: 0 };
    for (let i = 0; i < 500; i++) {
      a.model.reply(shapes[Math.floor(rand() * shapes.length)]!() as Record<string, unknown>);
      const r = await a.ask(`Pregunta de prueba número ${i}`);
      if (r.outcome === 'answered') {
        counts.answered++;
        expect(r.answer!.sources.length).toBeGreaterThan(0);
        expect(r.answer!.sources.every((s) => ['aportes-seguridad-social', 'inscripcion-rnc'].includes(s.slug) && s.reviewer.name)).toBe(true);
        expect(r.refusal).toBeNull();
      } else {
        counts.refused++;
        expect(r.answer).toBeNull();
        expect(r.refusal!.channels.length).toBeGreaterThan(0);
      }
    }
    expect(counts.answered + counts.refused).toBe(500);
    expect(counts.answered).toBeGreaterThan(0);
    const logged = ((await t.db.execute(sql`select count(*)::int as n from assistant_interactions where kind = 'ask' and outcome = 'answered' and cardinality(cited_refs) = 0`)).rows[0] as { n: number }).n;
    expect(logged).toBe(0);
  }, 180_000);
});
