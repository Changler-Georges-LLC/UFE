'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';

type M = Messages['categories'];
type Mode = 'idle' | 'rename' | 'merge';

/** Turns a refusal into words the person can act on; deleting offers archiving instead (AC-04.5). */
function refusal(code: string | undefined, m: M): { text: string; offerArchive: boolean } {
  if (code === 'category_has_entries') return { text: m.errors.hasEntries, offerArchive: true };
  if (code === 'category_from_template') return { text: m.errors.fromTemplate, offerArchive: true };
  if (code === 'category_in_use') return { text: m.errors.inUse, offerArchive: true };
  if (code === 'category_name_taken') return { text: m.errors.nameTaken, offerArchive: false };
  return { text: m.errors.generic, offerArchive: false };
}

/** One category: rename, merge into another of its kind, archive or use again, delete if nothing depends on it. */
export function CategoryRow({
  spaceId,
  category,
  label,
  mergeOptions,
  mergedIntoLabel,
  canManage,
  m,
}: {
  spaceId: string;
  category: LedgerAccount;
  label: string;
  /** Live categories of the same kind it could be merged into, with their display names. */
  mergeOptions: { id: string; label: string }[];
  mergedIntoLabel: string | null;
  canManage: boolean;
  m: M;
}) {
  const router = useRouter();
  const ids = { name: useId(), into: useId() };
  const [mode, setMode] = useState<Mode>('idle');
  const [name, setName] = useState(category.name ?? label);
  const [into, setInto] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ text: string; offerArchive: boolean } | null>(null);
  const a = m.actions;
  const intoLabel = mergeOptions.find((o) => o.id === into)?.label ?? '…';

  async function call(path: string, method: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    setProblem(null);
    const res = await fetch(`/v1/spaces/${spaceId}/${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      credentials: 'same-origin',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setMode('idle');
      router.refresh();
      return true;
    }
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setProblem(refusal(code, m));
    return false;
  }

  async function onRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return setProblem({ text: m.errors.name, offerArchive: false });
    await call(`categories/${category.id}`, 'PATCH', { name: name.trim() });
  }

  async function onMerge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!into) return;
    await call(`categories/${category.id}/merge`, 'POST', { intoId: into });
  }

  const archive = () => call(`accounts/${category.id}/archive`, 'POST');

  return (
    <li className={`category-row ${category.archived ? 'is-archived' : ''}`}>
      <div className="category-line">
        <span className="entry-main">
          <span className="person-name">
            {label}
            <span className="tag">{category.templateKey ? m.template : m.own}</span>
          </span>
          {category.archived && <span className="hint-text">{mergedIntoLabel ? format(m.mergedInto, { name: mergedIntoLabel }) : m.archivedNote}</span>}
        </span>
        {canManage && mode === 'idle' && (
          <span className="category-actions">
            {!category.archived && (
              <>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => setMode('rename')} aria-label={`${a.rename}: ${label}`}>
                  {a.rename}
                </button>
                {!category.required && mergeOptions.length > 0 && (
                  <button type="button" className="btn btn-ghost btn-small" onClick={() => setMode('merge')} aria-label={`${a.merge}: ${label}`}>
                    {a.merge}
                  </button>
                )}
                {!category.required && (
                  <button type="button" className="btn btn-ghost btn-small" onClick={archive} disabled={busy} aria-label={`${a.archive}: ${label}`}>
                    {a.archive}
                  </button>
                )}
              </>
            )}
            {category.archived && !category.mergedIntoId && (
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => call(`accounts/${category.id}/unarchive`, 'POST')}
                disabled={busy}
                aria-label={`${a.unarchive}: ${label}`}
              >
                {a.unarchive}
              </button>
            )}
            {!category.mergedIntoId && !category.required && (
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => call(`categories/${category.id}`, 'DELETE')}
                disabled={busy}
                aria-label={`${a.delete}: ${label}`}
              >
                {a.delete}
              </button>
            )}
          </span>
        )}
      </div>

      {problem && (
        <div className="notice notice-info category-problem" role="alert">
          <span>{problem.text}</span>
          {problem.offerArchive && !category.archived && (
            <button type="button" className="btn btn-primary btn-small" onClick={archive} disabled={busy}>
              {a.archive}
            </button>
          )}
        </div>
      )}

      {mode === 'rename' && (
        <form className="settle-form" onSubmit={onRename} noValidate>
          <div className="field">
            <label htmlFor={ids.name}>{m.renameLabel}</label>
            <div className="input-row">
              <input id={ids.name} maxLength={80} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
          </div>
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {busy ? a.working : a.save}
            </button>
            {category.templateKey && category.name && (
              <button type="button" className="btn btn-ghost btn-small" onClick={() => call(`categories/${category.id}`, 'PATCH', { name: null })} disabled={busy}>
                {a.restoreName}
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setMode('idle')} disabled={busy}>
              {a.cancel}
            </button>
          </div>
        </form>
      )}

      {mode === 'merge' && (
        <form className="settle-form" onSubmit={onMerge} noValidate>
          <div className="field">
            <label htmlFor={ids.into}>{m.mergeLabel}</label>
            <div className="input-row">
              <select id={ids.into} value={into} onChange={(e) => setInto(e.target.value)}>
                <option value="">{m.choose}</option>
                {mergeOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {into && <p className="hint-text">{format(m.mergeHelp, { name: intoLabel })}</p>}
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy || !into}>
              {busy ? a.working : m.mergeConfirm}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setMode('idle')} disabled={busy}>
              {a.cancel}
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

/** A category of your own, spending or income. */
export function NewCategoryForm({ spaceId, m }: { spaceId: string; m: M }) {
  const router = useRouter();
  const ids = { type: useId(), name: useId() };
  const [type, setType] = useState<'expense' | 'income'>('expense');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return setNote({ ok: false, text: m.errors.name });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/categories`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ type, name: name.trim() }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      key.current = null;
      setNote({ ok: true, text: format(m.add.saved, { name: name.trim() }) });
      setName('');
      return router.refresh();
    }
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    key.current = null;
    setNote({ ok: false, text: refusal(code, m).text });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="new-category-title">
      <h2 id="new-category-title">{m.add.title}</h2>
      <div role="status">{note && <div className={`notice ${note.ok ? 'notice-ok' : 'notice-error'}`}>{note.text}</div>}</div>
      <div className="field">
        <label htmlFor={ids.type}>{m.add.type}</label>
        <div className="input-row">
          <select id={ids.type} value={type} onChange={(e) => setType(e.target.value as 'expense' | 'income')}>
            <option value="expense">{m.expense}</option>
            <option value="income">{m.income}</option>
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.name}>{m.add.name}</label>
        <div className="input-row">
          <input id={ids.name} maxLength={80} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} placeholder={m.add.nameHint} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? m.add.submitting : m.add.submit}
      </button>
    </form>
  );
}
