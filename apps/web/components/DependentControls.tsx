'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { type DependentView, RELATIONSHIPS, type Relationship } from '@/lib/dependents';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor } from '@/lib/money';

type M = Messages['dependents'];

function CategoryChecks({
  options,
  picked,
  onChange,
  legend,
  names,
}: {
  options: LedgerAccount[];
  picked: string[];
  onChange: (ids: string[]) => void;
  legend: string;
  names: Messages['accountNames'];
}) {
  return (
    <fieldset className="sharing-members">
      <legend>{legend}</legend>
      {options.map((c) => (
        <label key={c.id} className="check-field">
          <input type="checkbox" checked={picked.includes(c.id)} onChange={(e) => onChange(e.target.checked ? [...picked, c.id] : picked.filter((p) => p !== c.id))} />
          <span>{accountName(c, names)}</span>
        </label>
      ))}
    </fieldset>
  );
}

const errorText = (code: string | undefined, details: { dependentName?: string } | undefined, m: M) =>
  code === 'category_attributed' ? format(m.errors.taken, { name: details?.dependentName ?? '' }) : m.errors.generic;

/** US-037: one dependent — what they cost this month, over a year, and where it went. */
export function DependentCard({
  spaceId,
  dependent,
  categories,
  available,
  currency,
  locale,
  canEdit,
  m,
  names,
}: {
  spaceId: string;
  dependent: DependentView;
  /** Every spending category of the space, to name the ones attributed. */
  categories: LedgerAccount[];
  /** Categories this dependent may take. */
  available: LedgerAccount[];
  currency: string;
  locale: Locale;
  canEdit: boolean;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const d = dependent;
  const money = (minor: string) => formatMinor(minor, currency, locale);
  const nameOf = (id: string) => {
    const c = categories.find((x) => x.id === id);
    return c ? accountName(c, names) : '—';
  };
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState(d.categories.map((c) => c.id));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(path: string, method: 'PATCH' | 'POST', body: object) {
    setError(null);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/dependents/${d.id}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setEditing(false);
      return router.refresh();
    }
    const err = ((await res?.json().catch(() => null)) as { error?: { code?: string; details?: { dependentName?: string } } } | null)?.error;
    setError(errorText(err?.code, err?.details, m));
  }

  return (
    <section className={`card wide-card ${d.archived ? 'goal-card is-abandoned' : ''}`} aria-labelledby={`dep-${d.id}`}>
      <div className="card-head">
        <h2 id={`dep-${d.id}`}>{d.name}</h2>
        <span className="tag">{d.archived ? m.archivedTag : m.relationships[d.relationship]}</span>
      </div>
      {d.note && <p className="hint-text">{d.note}</p>}
      {!d.archived && (
        <dl className="income-compare">
          <div>
            <dt>{m.thisMonth}</dt>
            <dd className="num">{money(d.monthMinor)}</dd>
          </div>
          <div>
            <dt>{m.last12}</dt>
            <dd className="num">{money(d.last12Minor)}</dd>
          </div>
        </dl>
      )}
      {!d.archived && <p className="hint-text">{format(m.average, { amount: money(d.averageMinor) })}</p>}
      {!d.archived &&
        (d.categories.length === 0 ? (
          <p className="asset-unvalued">{m.noCategories}</p>
        ) : (
          <ul className="goal-lines">
            {d.categories.map((c) => (
              <li key={c.id}>
                <span>{nameOf(c.id)}</span>
                <span className="num">{money(c.monthMinor)}</span>
              </li>
            ))}
          </ul>
        ))}
      {canEdit && !editing && (
        <div className="expected-actions goal-actions">
          {!d.archived && (
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setEditing(true)}>
              {m.edit}
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => send(d.archived ? '/unarchive' : '/archive', 'POST', {})}>
            {d.archived ? m.unarchive : m.archive}
          </button>
        </div>
      )}
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      {editing && (
        <form
          className="settle-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void send('', 'PATCH', { categoryAccountIds: picked });
          }}
        >
          <CategoryChecks options={available} picked={picked} onChange={setPicked} legend={m.form.categories} names={names} />
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {m.save}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setEditing(false)} disabled={busy}>
              {m.cancel}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/** US-037: someone whose costs the household carries — a name, a relationship, their categories. */
export function DependentForm({ spaceId, available, m, names }: { spaceId: string; available: LedgerAccount[]; m: M; names: Messages['accountNames'] }) {
  const router = useRouter();
  const f = m.form;
  const ids = { name: useId(), relationship: useId(), note: useId() };
  const [name, setName] = useState('');
  const [relationship, setRelationship] = useState<Relationship>('child');
  const [note, setNote] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!name.trim()) return setMessage({ ok: false, text: m.errors.name });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/dependents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ name: name.trim(), relationship, categoryAccountIds: picked, ...(note.trim() ? { note: note.trim() } : {}) }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setMessage({ ok: true, text: format(f.saved, { name: name.trim() }) });
      setName('');
      setNote('');
      setPicked([]);
      return router.refresh();
    }
    const err = ((await res?.json().catch(() => null)) as { error?: { code?: string; details?: { dependentName?: string } } } | null)?.error;
    setMessage({ ok: false, text: errorText(err?.code, err?.details, m) });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="dependent-form-title">
      <h2 id="dependent-form-title">{f.title}</h2>
      <p className="hint-text">{f.lead}</p>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.name}>{f.name}</label>
          <div className="input-row">
            <input id={ids.name} maxLength={80} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.relationship}>{f.relationship}</label>
          <div className="input-row">
            <select id={ids.relationship} value={relationship} onChange={(e) => setRelationship(e.target.value as Relationship)}>
              {RELATIONSHIPS.map((r) => (
                <option key={r} value={r}>
                  {m.relationships[r]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      {available.length === 0 ? <p className="hint-text">{f.noFree}</p> : <CategoryChecks options={available} picked={picked} onChange={setPicked} legend={f.categories} names={names} />}
      <p className="hint-text">{f.categoriesHelp}</p>
      <div className="field">
        <label htmlFor={ids.note}>{f.note}</label>
        <div className="input-row">
          <input id={ids.note} maxLength={200} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? f.submitting : f.submit}
      </button>
    </form>
  );
}
