/**
 * US-073 / FR-143, FR-144, FR-145: entries made without a connection. Each is kept on this device,
 * encrypted with a key that belongs to its space and never leaves the device, under the idempotency
 * key it will be posted with — so however many times it is sent, it is recorded once (AC-13.3). What
 * the server refuses on arrival is a conflict: kept with both versions, for the person to decide
 * (AC-13.4). Signing out deletes the queue and the keys (AC-13.6).
 */

export interface SpendBody {
  payee?: string;
  spentOn: string;
  paymentAccountId: string;
  totalMinor: string;
  lines: { categoryAccountId: string; weight: number }[];
  note?: string;
}

export interface QueuedSpend {
  /** Also the idempotency key it is posted with. */
  id: string;
  spaceId: string;
  kind: 'spend';
  body: SpendBody;
  /** As the person saw them when saving, to show the entry without asking the server. */
  labels: { amount: string; category: string; account: string };
  createdAt: string;
  state: 'pending' | 'conflict';
  /** What the server said when it refused it. */
  conflict?: { code: string; details: Record<string, unknown> | null; at: string };
}

interface Sealed {
  id: string;
  spaceId: string;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

/** Where sealed entries and the per-space keys live: IndexedDB in a browser, a Map in tests. */
export interface OfflineStore {
  key(spaceId: string): Promise<CryptoKey | undefined>;
  putKey(spaceId: string, key: CryptoKey): Promise<void>;
  all(): Promise<Sealed[]>;
  put(item: Sealed): Promise<void>;
  remove(id: string): Promise<void>;
  /** Everything — entries and keys. */
  wipe(): Promise<void>;
}

export type SendOutcome = { ok: true } | { network: true } | { signedOut: true } | { conflict: { code: string; details: Record<string, unknown> | null } };

/** What one sync did, so the page can say it. */
export interface SyncResult {
  sent: number;
  conflicts: number;
  waiting: number;
}

export class OfflineQueue {
  private syncing: Promise<SyncResult> | null = null;

  constructor(
    private readonly store: OfflineStore,
    private readonly subtle: SubtleCrypto = globalThis.crypto.subtle,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** A per-space key, made on first use; it cannot be read out of the device's key store (non-extractable). */
  private async keyFor(spaceId: string): Promise<CryptoKey> {
    const existing = await this.store.key(spaceId);
    if (existing) return existing;
    const key = await this.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await this.store.putKey(spaceId, key);
    return key;
  }

  private async seal(item: QueuedSpend): Promise<Sealed> {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const data = await this.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`${item.spaceId}:${item.id}`) }, await this.keyFor(item.spaceId), new TextEncoder().encode(JSON.stringify(item)));
    return { id: item.id, spaceId: item.spaceId, iv, data };
  }

  private async open(sealed: Sealed): Promise<QueuedSpend | null> {
    const key = await this.store.key(sealed.spaceId);
    if (!key) return null;
    try {
      const plain = await this.subtle.decrypt({ name: 'AES-GCM', iv: sealed.iv, additionalData: new TextEncoder().encode(`${sealed.spaceId}:${sealed.id}`) }, key, sealed.data);
      return JSON.parse(new TextDecoder().decode(plain)) as QueuedSpend;
    } catch {
      return null;
    }
  }

  async add(spaceId: string, id: string, body: SpendBody, labels: QueuedSpend['labels']): Promise<QueuedSpend> {
    const item: QueuedSpend = { id, spaceId, kind: 'spend', body, labels, createdAt: this.now().toISOString(), state: 'pending' };
    await this.store.put(await this.seal(item));
    return item;
  }

  /** This space's queue, oldest first. */
  async list(spaceId: string): Promise<QueuedSpend[]> {
    const sealed = (await this.store.all()).filter((s) => s.spaceId === spaceId);
    const items = (await Promise.all(sealed.map((s) => this.open(s)))).filter((i): i is QueuedSpend => i !== null);
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Across every space: what signing out would lose. */
  async count(): Promise<number> {
    return (await this.store.all()).length;
  }

  /**
   * FR-144: post what is pending, oldest first, each with its own key. A lost answer is just tried
   * again — the server returns what it already recorded. A refusal becomes a conflict, untouched.
   * One sync at a time: a second call while one runs gets the same result.
   */
  sync(spaceId: string, send: (item: QueuedSpend) => Promise<SendOutcome>): Promise<SyncResult> {
    this.syncing ??= this.run(spaceId, send).finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  private async run(spaceId: string, send: (item: QueuedSpend) => Promise<SendOutcome>): Promise<SyncResult> {
    const result: SyncResult = { sent: 0, conflicts: 0, waiting: 0 };
    const items = await this.list(spaceId);
    let stopped = false;
    for (const item of items) {
      if (item.state === 'conflict') {
        result.conflicts++;
        continue;
      }
      if (stopped) {
        result.waiting++;
        continue;
      }
      const outcome = await send(item);
      if ('ok' in outcome) {
        await this.store.remove(item.id);
        result.sent++;
      } else if ('conflict' in outcome) {
        await this.store.put(await this.seal({ ...item, state: 'conflict', conflict: { ...outcome.conflict, at: this.now().toISOString() } }));
        result.conflicts++;
      } else {
        // No connection, or no session: everything still waiting stays exactly as it is.
        stopped = true;
        result.waiting++;
      }
    }
    return result;
  }

  /**
   * FR-145: the person's decision on a conflict — the entry as they corrected it, under a new key (the
   * refused one recorded nothing), back in the queue. Nothing here picks a value for them.
   */
  async resolve(id: string, newId: string, body: SpendBody, labels: QueuedSpend['labels']): Promise<QueuedSpend | null> {
    const sealed = (await this.store.all()).find((s) => s.id === id);
    const item = sealed ? await this.open(sealed) : null;
    if (!item) return null;
    await this.store.remove(id);
    const next: QueuedSpend = { id: newId, spaceId: item.spaceId, kind: 'spend', body, labels, createdAt: item.createdAt, state: 'pending' };
    await this.store.put(await this.seal(next));
    return next;
  }

  async discard(id: string): Promise<void> {
    await this.store.remove(id);
  }

  /** AC-13.6: on sign-out, the entries and every space's key go. */
  async wipe(): Promise<void> {
    await this.store.wipe();
  }
}

/** A server answer as a sync outcome: success (a replay included), keep waiting, or a refusal to show. */
export async function outcomeOf(res: Response | null): Promise<SendOutcome> {
  if (!res) return { network: true };
  if (res.ok) return { ok: true };
  if (res.status === 401) return { signedOut: true };
  if (res.status >= 500 || res.status === 408 || res.status === 429) return { network: true };
  const body = (await res.json().catch(() => null)) as { error?: { code?: string; details?: unknown } } | null;
  const details = body?.error?.details;
  return { conflict: { code: body?.error?.code ?? `http_${res.status}`, details: details && typeof details === 'object' && !Array.isArray(details) ? (details as Record<string, unknown>) : null } };
}

/** The codes a conflict is explained with; any other is shown as "UFE did not accept it". */
export const CONFLICT_CODES = ['period_locked', 'account_not_postable', 'account_not_found', 'account_not_money', 'account_not_expense', 'forbidden', 'controls_blocked'] as const;

// ---- IndexedDB, in the browser ---------------------------------------------------------------------

const DB_NAME = 'ufe-offline';

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function openDb(): Promise<IDBDatabase> {
  const r = indexedDB.open(DB_NAME, 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('entries', { keyPath: 'id' });
    r.result.createObjectStore('keys');
  };
  return request(r);
}

async function withStore<T>(name: 'entries' | 'keys', mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await request(fn(db.transaction(name, mode).objectStore(name)));
  } finally {
    db.close();
  }
}

export const browserStore: OfflineStore = {
  key: (spaceId) => withStore('keys', 'readonly', (s) => s.get(spaceId) as IDBRequest<CryptoKey | undefined>),
  putKey: async (spaceId, key) => void (await withStore('keys', 'readwrite', (s) => s.put(key, spaceId))),
  all: () => withStore('entries', 'readonly', (s) => s.getAll() as IDBRequest<Sealed[]>),
  put: async (item) => void (await withStore('entries', 'readwrite', (s) => s.put(item))),
  remove: async (id) => void (await withStore('entries', 'readwrite', (s) => s.delete(id))),
  wipe: () =>
    new Promise((resolve) => {
      const r = indexedDB.deleteDatabase(DB_NAME);
      r.onsuccess = r.onerror = r.onblocked = () => resolve();
    }),
};

/** The browser's queue, or none where there is no IndexedDB (server rendering, a locked-down browser). */
export function deviceQueue(): OfflineQueue | null {
  return typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle ? null : new OfflineQueue(browserStore);
}

/** A Map-backed store, for tests. */
export function memoryStore(): OfflineStore & { sealed: Map<string, Sealed> } {
  const sealed = new Map<string, Sealed>();
  const keys = new Map<string, CryptoKey>();
  return {
    sealed,
    key: async (spaceId) => keys.get(spaceId),
    putKey: async (spaceId, key) => void keys.set(spaceId, key),
    all: async () => [...sealed.values()],
    put: async (item) => void sealed.set(item.id, item),
    remove: async (id) => void sealed.delete(id),
    wipe: async () => {
      sealed.clear();
      keys.clear();
    },
  };
}
