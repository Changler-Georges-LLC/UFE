'use client';

import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { sendJson } from '@/lib/api';
import { format, type Messages } from '@/lib/i18n';

type M = Messages['exportData']['restore'];
type Kind = 'personal' | 'household' | 'business';

interface Restored {
  id: string;
  kind: Kind;
  name: string | null;
  entries: number;
  balancesChecked: number;
  documentsChecked: number;
}

export const RESTORE_ERRORS = ['archive_unreadable', 'archive_too_large', 'archive_not_ufe', 'archive_format_unknown', 'archive_newer', 'archive_damaged', 'restore_mismatch', 'restore_one_person', 'personal_space_not_empty', 'restore_two_personal'] as const;

/**
 * US-066 / FR-132: an export brought back. The ZIP goes as it is; the API checks every file, restores
 * into a fresh space and compares every balance and document checksum before keeping anything.
 */
export function RestoreArchive({ m, kinds }: { m: M; kinds: Record<Kind, string> }) {
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restored, setRestored] = useState<Restored[] | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  async function onPick(file: File | undefined) {
    if (!file) return;
    setError(null);
    setRestored(null);
    setBusy(true);
    const res = await fetch('/v1/restore', { method: 'POST', headers: { 'content-type': 'application/zip' }, credentials: 'same-origin', body: file }).catch(() => null);
    setBusy(false);
    if (input.current) input.current.value = '';
    if (res?.ok) {
      setRestored(((await res.json()) as { spaces: Restored[] }).spaces);
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    const known = RESTORE_ERRORS.find((e) => e === code);
    setError(known ? m.errors[known] : res?.status === 413 ? m.errors.archive_too_large : m.errors.generic);
  }

  async function open(spaceId: string) {
    setOpening(spaceId);
    const result = await sendJson('PUT', '/v1/auth/session/space', { spaceId });
    setOpening(null);
    if (result.ok) router.push('/inicio');
  }

  const label = (s: Restored) => (s.kind === 'personal' ? kinds.personal : `${kinds[s.kind]} · ${s.name ?? ''}`);

  return (
    <div className="stack">
      <input ref={input} id={id} type="file" accept=".zip,application/zip" className="visually-hidden" onChange={(e) => onPick(e.target.files?.[0])} disabled={busy} />
      <label htmlFor={id} className="btn btn-ghost btn-block" aria-busy={busy}>
        {busy ? m.restoring : m.choose}
      </label>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {restored && (
        <div className="notice notice-ok" role="status">
          <p>{m.done}</p>
          <ul className="entries">
            {restored.map((s) => (
              <li key={s.id} className="entry-row">
                <span>
                  <span className="person-name">{label(s)}</span>
                  <span className="hint-text block">{format(m.checked, { entries: String(s.entries), balances: String(s.balancesChecked), documents: String(s.documentsChecked) })}</span>
                </span>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => open(s.id)} disabled={opening !== null}>
                  {opening === s.id ? m.opening : m.open}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
