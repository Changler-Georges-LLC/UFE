'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';

/** US-108 / FR-241: "this bank account is my account X" — so the two can be compared. Changes neither. */
export function LinkAccount({
  spaceId,
  connectionId,
  accountRef,
  linkedTo,
  options,
  t,
}: {
  spaceId: string;
  connectionId: string;
  accountRef: string;
  linkedTo: string | null;
  options: { id: string; name: string }[];
  t: Messages['connections']['link'];
}) {
  const id = useId();
  const router = useRouter();
  const [value, setValue] = useState(linkedTo ?? '');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const url = `/v1/spaces/${spaceId}/connections/${connectionId}/links/${encodeURIComponent(accountRef)}`;

  async function save(next: string) {
    setBusy(true);
    setNote(null);
    const res = await fetch(url, {
      method: next ? 'PUT' : 'DELETE',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      ...(next ? { body: JSON.stringify({ accountId: next }) } : {}),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setValue(next);
      setNote(next ? t.saved : null);
      router.refresh();
    } else {
      setNote(t.error);
    }
  }

  return (
    <div className="field">
      <label htmlFor={id}>{t.label}</label>
      <div className="input-row">
        <select id={id} value={value} disabled={busy} onChange={(e) => save(e.target.value)}>
          <option value="">{t.none}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </div>
      {note && (
        <p role="status" className="hint-text">
          {note}
        </p>
      )}
    </div>
  );
}
