import { describe, expect, it } from 'vitest';
import { LOCALES } from '@ufe/shared';
import { MESSAGES } from '@/lib/i18n';
import { forgetDevice } from '@/lib/native';
import { CONFLICT_CODES, memoryStore, OfflineQueue, outcomeOf, type QueuedSpend, type SendOutcome, type SpendBody } from '@/lib/offline';

const body = (minor: string, spentOn = '2026-11-12'): SpendBody => ({ spentOn, paymentAccountId: 'cash', totalMinor: minor, lines: [{ categoryAccountId: 'food', weight: 1 }] });
const labels = (amount: string) => ({ amount, category: 'Comida', account: 'Efectivo' });

/** A server that records by idempotency key, as the API does: the same key twice is one spend. */
function server() {
  const recorded = new Map<string, SpendBody>();
  return {
    recorded,
    send: async (item: QueuedSpend): Promise<SendOutcome> => {
      recorded.set(item.id, recorded.get(item.id) ?? item.body);
      return { ok: true };
    },
  };
}

describe('US-073 entries made offline', () => {
  it('AC-13.3: five offline entries and one reconnect make exactly five — even when answers are lost on the way', async () => {
    const q = new OfflineQueue(memoryStore());
    for (let i = 1; i <= 5; i++) await q.add('casa', crypto.randomUUID(), body(`${i}00`), labels(`RD$${i}.00`));
    expect((await q.list('casa')).map((i) => i.state)).toEqual(['pending', 'pending', 'pending', 'pending', 'pending']);

    const s = server();
    // The signal drops right after the third arrives: it was recorded, but the answer never came back.
    let calls = 0;
    const flaky = async (item: QueuedSpend): Promise<SendOutcome> => {
      calls++;
      await s.send(item);
      return calls === 3 ? { network: true } : { ok: true };
    };
    expect(await q.sync('casa', flaky)).toEqual({ sent: 2, conflicts: 0, waiting: 3 });
    // Reconnect: the third is sent again with its same key — the server already has it — then the rest.
    expect(await q.sync('casa', s.send)).toEqual({ sent: 3, conflicts: 0, waiting: 0 });
    expect(s.recorded.size).toBe(5);
    expect([...s.recorded.values()].map((b) => b.totalMinor).sort()).toEqual(['100', '200', '300', '400', '500']);
    expect(await q.list('casa')).toEqual([]);
  });

  it('two syncs at once (the online event and a tap) post each entry once', async () => {
    const q = new OfflineQueue(memoryStore());
    for (let i = 0; i < 3; i++) await q.add('casa', crypto.randomUUID(), body('100'), labels('RD$1.00'));
    const posted: string[] = [];
    const send = async (item: QueuedSpend): Promise<SendOutcome> => {
      posted.push(item.id);
      await new Promise((r) => setTimeout(r, 5));
      return { ok: true };
    };
    const [a, b] = await Promise.all([q.sync('casa', send), q.sync('casa', send)]);
    expect(a).toEqual(b);
    expect(posted).toHaveLength(3);
    expect(new Set(posted).size).toBe(3);
  });

  it('AC-13.4: a refusal on arrival is a conflict — both versions kept, nothing chosen until the person decides', async () => {
    const q = new OfflineQueue(memoryStore());
    const id = crypto.randomUUID();
    await q.add('negocio', id, body('25000', '2026-10-30'), labels('RD$250.00'));
    await q.add('negocio', crypto.randomUUID(), body('100', '2026-11-12'), labels('RD$1.00'));
    const s = server();
    const send = async (item: QueuedSpend): Promise<SendOutcome> =>
      item.body.spentOn < '2026-11-01' ? { conflict: { code: 'period_locked', details: { lockedThrough: '2026-10-31' } } } : s.send(item);
    expect(await q.sync('negocio', send)).toEqual({ sent: 1, conflicts: 1, waiting: 0 });
    const [left] = await q.list('negocio');
    expect(left).toMatchObject({ id, state: 'conflict', body: { spentOn: '2026-10-30', totalMinor: '25000' }, conflict: { code: 'period_locked', details: { lockedThrough: '2026-10-31' } } });
    // Syncing again changes nothing about it: no value is picked for the person.
    expect(await q.sync('negocio', send)).toEqual({ sent: 0, conflicts: 1, waiting: 0 });
    expect((await q.list('negocio'))[0]).toEqual(left);

    // They correct the date; it goes back as a new entry and is sent.
    const fresh = crypto.randomUUID();
    await q.resolve(id, fresh, body('25000', '2026-11-03'), labels('RD$250.00'));
    expect(await q.sync('negocio', send)).toEqual({ sent: 1, conflicts: 0, waiting: 0 });
    expect(s.recorded.get(fresh)?.spentOn).toBe('2026-11-03');
    expect(s.recorded.has(id)).toBe(false);

    // Or discards one.
    const other = crypto.randomUUID();
    await q.add('negocio', other, body('1', '2026-10-01'), labels('RD$0.01'));
    await q.sync('negocio', send);
    await q.discard(other);
    expect(await q.list('negocio')).toEqual([]);
  });

  it('FR-143: kept encrypted, with a key per space; a session that ended keeps everything waiting', async () => {
    const store = memoryStore();
    const q = new OfflineQueue(store);
    await q.add('casa', 'a1', body('4321'), labels('RD$43.21'));
    await q.add('negocio', 'b1', body('9999'), labels('RD$99.99'));
    for (const sealed of store.sealed.values()) {
      const text = new TextDecoder().decode(sealed.data);
      expect(text).not.toContain('4321');
      expect(text).not.toContain('Comida');
    }
    expect(await store.key('casa')).not.toBe(await store.key('negocio'));
    // A sealed entry moved to another space cannot be opened there.
    store.sealed.set('b1', { ...store.sealed.get('b1')!, spaceId: 'casa' });
    expect((await q.list('casa')).map((i) => i.id)).toEqual(['a1']);
    // Signed out mid-sync: nothing is lost or changed.
    expect(await q.sync('casa', async () => ({ signedOut: true }))).toEqual({ sent: 0, conflicts: 0, waiting: 1 });
    expect(await q.count()).toBe(2);
  });

  it('AC-13.6: signing out deletes the entries and every space key', async () => {
    const store = memoryStore();
    const q = new OfflineQueue(store);
    await q.add('casa', 'a1', body('100'), labels('RD$1.00'));
    await q.wipe();
    expect(await q.count()).toBe(0);
    expect(await store.key('casa')).toBeUndefined();
  });

  it('reads a server answer as: done, try later, signed out, or a conflict to show', async () => {
    const res = (status: number, json?: unknown) => new Response(json === undefined ? null : JSON.stringify(json), { status });
    expect(await outcomeOf(null)).toEqual({ network: true });
    expect(await outcomeOf(res(201, {}))).toEqual({ ok: true });
    expect(await outcomeOf(res(503))).toEqual({ network: true });
    expect(await outcomeOf(res(401))).toEqual({ signedOut: true });
    expect(await outcomeOf(res(409, { error: { code: 'period_locked', details: { lockedThrough: '2026-10-31' } } }))).toEqual({
      conflict: { code: 'period_locked', details: { lockedThrough: '2026-10-31' } },
    });
    expect(await outcomeOf(res(400, { error: { code: 'validation_failed', details: [{ path: ['x'] }] } }))).toEqual({ conflict: { code: 'validation_failed', details: null } });
  });

  it('every conflict is explained in every language, and sign-out takes the queue with it', async () => {
    for (const locale of LOCALES) {
      expect(Object.keys(MESSAGES[locale].capture.offline.reasons).sort()).toEqual([...CONFLICT_CODES, 'other'].sort());
      expect(MESSAGES[locale].account.unsentWarning).toContain('{n}');
    }
    const store = memoryStore();
    const q = new OfflineQueue(store);
    await q.add('casa', 'a1', body('100'), labels('RD$1.00'));
    await forgetDevice({}, q);
    expect(await q.count()).toBe(0);
  });
});
