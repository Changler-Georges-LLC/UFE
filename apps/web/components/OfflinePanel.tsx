'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { CONFLICT_CODES, deviceQueue, outcomeOf, type QueuedSpend } from '@/lib/offline';

type M = Messages['capture']['offline'];

/** Tells every listener on the page that the queue changed (a spend was kept offline). */
export const QUEUE_CHANGED = 'ufe:queue-changed';

/**
 * US-073 / FR-144, FR-145: what was saved without a connection — shown as pending, sent by itself
 * when the connection is back (or at a tap), each exactly once. What the server refuses on arrival is
 * shown with both versions side by side, and stays until the person corrects it or lets it go.
 */
export function OfflinePanel({ spaceId, categories, payers, m, names }: { spaceId: string; categories: LedgerAccount[]; payers: LedgerAccount[]; m: M; names: Messages['accountNames'] }) {
  const router = useRouter();
  const [items, setItems] = useState<QueuedSpend[]>([]);
  const [online, setOnline] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const q = deviceQueue();
    setItems(q ? await q.list(spaceId) : []);
  }, [spaceId]);

  const sync = useCallback(async () => {
    const q = deviceQueue();
    if (!q || !navigator.onLine) return refresh();
    setBusy(true);
    const result = await q.sync(spaceId, async (item) =>
      outcomeOf(
        await fetch(`/v1/spaces/${spaceId}/spending`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': item.id },
          credentials: 'same-origin',
          body: JSON.stringify(item.body),
        }).catch(() => null),
      ),
    );
    setBusy(false);
    await refresh();
    if (result.sent > 0) {
      setNote(format(m.sent, { n: String(result.sent) }));
      router.refresh();
    }
  }, [m.sent, refresh, router, spaceId]);

  useEffect(() => {
    setOnline(navigator.onLine);
    void sync();
    const up = () => {
      setOnline(true);
      void sync();
    };
    const down = () => setOnline(false);
    const changed = () => void sync();
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    window.addEventListener(QUEUE_CHANGED, changed);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
      window.removeEventListener(QUEUE_CHANGED, changed);
    };
  }, [sync]);

  const pending = items.filter((i) => i.state === 'pending');
  const conflicts = items.filter((i) => i.state === 'conflict');
  if (online && items.length === 0 && !note) return null;

  return (
    <section className="card wide-card" aria-labelledby="offline-title">
      <h2 id="offline-title">{m.title}</h2>
      {!online && <p className="notice notice-info">{m.offline}</p>}
      <div role="status">{note && <p className="notice notice-ok">{note}</p>}</div>
      {pending.length > 0 && (
        <>
          <ul className="entries">
            {pending.map((i) => (
              <li key={i.id} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">
                    {i.labels.amount} · {i.labels.category}
                    <span className="tag">{m.pending}</span>
                  </span>
                  <span className="hint-text">
                    {i.labels.account} · {i.body.spentOn}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <button type="button" className="btn btn-ghost btn-block" onClick={() => void sync()} disabled={busy || !online}>
            {busy ? m.sending : m.sendNow}
          </button>
        </>
      )}
      {conflicts.map((c) => (
        <Conflict key={c.id} item={c} categories={categories} payers={payers} m={m} names={names} onDone={() => void sync()} />
      ))}
    </section>
  );
}

/** AC-13.4: both versions, side by side; nothing chosen until the person chooses. */
function Conflict({ item, categories, payers, m, names, onDone }: { item: QueuedSpend; categories: LedgerAccount[]; payers: LedgerAccount[]; m: M; names: Messages['accountNames']; onDone: () => void }) {
  const ids = { date: useId(), payer: useId(), category: useId() };
  // The fields start from what the person wrote offline — never from the server's side.
  const [date, setDate] = useState(item.body.spentOn);
  const [payer, setPayer] = useState(item.body.paymentAccountId);
  const [category, setCategory] = useState(item.body.lines[0]?.categoryAccountId ?? '');
  const code = item.conflict?.code ?? '';
  const known = CONFLICT_CODES.find((k) => k === code);
  const lockedThrough = typeof item.conflict?.details?.lockedThrough === 'string' ? item.conflict.details.lockedThrough : null;
  const server = known ? format(m.reasons[known], { date: lockedThrough ?? '—' }) : m.reasons.other;
  const nameOf = (list: LedgerAccount[], id: string, fallback: string) => {
    const a = list.find((x) => x.id === id);
    return a ? accountName(a, names) : fallback;
  };

  async function resend() {
    const q = deviceQueue();
    if (!q) return;
    await q.resolve(item.id, crypto.randomUUID(), { ...item.body, spentOn: date, paymentAccountId: payer, lines: [{ categoryAccountId: category, weight: 1 }] }, {
      amount: item.labels.amount,
      category: nameOf(categories, category, item.labels.category),
      account: nameOf(payers, payer, item.labels.account),
    });
    onDone();
  }

  async function discard() {
    await deviceQueue()?.discard(item.id);
    onDone();
  }

  return (
    <div className="conflict" role="group" aria-label={m.conflictTitle}>
      <h3>{m.conflictTitle}</h3>
      <div className="conflict-sides">
        <div className="conflict-side">
          <span className="hint-text">{m.yours}</span>
          <span className="person-name">
            {item.labels.amount} · {item.labels.category}
          </span>
          <span className="hint-text">
            {item.labels.account} · {item.body.spentOn}
          </span>
        </div>
        <div className="conflict-side">
          <span className="hint-text">{m.theirs}</span>
          <span>{server}</span>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.date}>{m.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.payer}>{m.paidWith}</label>
          <div className="input-row">
            <select id={ids.payer} value={payer} onChange={(e) => setPayer(e.target.value)}>
              {!payers.some((p) => p.id === payer) && <option value={payer}>{item.labels.account}</option>}
              {payers.map((p) => (
                <option key={p.id} value={p.id}>
                  {accountName(p, names)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.category}>{m.category}</label>
          <div className="input-row">
            <select id={ids.category} value={category} onChange={(e) => setCategory(e.target.value)}>
              {!categories.some((c) => c.id === category) && <option value={category}>{item.labels.category}</option>}
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {accountName(c, names)}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <div className="settle-actions">
        <button type="button" className="btn btn-primary btn-small" onClick={() => void resend()}>
          {m.resend}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => void discard()}>
          {m.discard}
        </button>
      </div>
    </div>
  );
}
