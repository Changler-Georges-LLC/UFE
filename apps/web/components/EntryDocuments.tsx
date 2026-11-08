'use client';

import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { RECEIPT_TYPES, type UploadResult, uploadDocument } from '@/lib/spending';

type M = Messages['entryPage'];

const message = (result: UploadResult, m: M) => (result === 'type' ? m.errors.type : result === 'size' ? m.errors.size : result === 'full' ? m.errors.full : m.errors.generic);

/** US-062: a new document for an entry — picked, uploaded at once — with an optional label. */
export function AttachToEntry({ spaceId, entryId, m }: { spaceId: string; entryId: string; m: M }) {
  const router = useRouter();
  const ids = { file: useId(), label: useId() };
  const input = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPick(file: File | undefined) {
    if (!file) return;
    setError(null);
    setBusy(true);
    const result = await uploadDocument(`/v1/spaces/${spaceId}/entries/${entryId}/attachments`, file, label.trim() ? { 'x-label': encodeURIComponent(label.trim()) } : {});
    setBusy(false);
    if (input.current) input.current.value = '';
    if (result === 'ok') {
      setLabel('');
      return router.refresh();
    }
    setError(message(result, m));
  }

  return (
    <div className="stack">
      <div className="field">
        <label htmlFor={ids.label}>{m.label}</label>
        <div className="input-row">
          <input id={ids.label} maxLength={80} autoComplete="off" placeholder={m.labelHint} value={label} onChange={(e) => setLabel(e.target.value)} />
        </div>
      </div>
      <input ref={input} id={ids.file} type="file" accept={RECEIPT_TYPES.join(',')} className="visually-hidden" onChange={(e) => onPick(e.target.files?.[0])} disabled={busy} />
      <label htmlFor={ids.file} className="btn btn-primary">
        {busy ? m.attaching : m.attach}
      </label>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** AC-11.4: a replacement becomes the current version; the one before stays in the history. */
export function ReplaceDocument({ spaceId, attachmentId, label, m }: { spaceId: string; attachmentId: string; label: string; m: M }) {
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPick(file: File | undefined) {
    if (!file) return;
    setError(null);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/attachments/${attachmentId}/versions`, {
      method: 'POST',
      headers: { 'content-type': file.type, 'x-filename': encodeURIComponent(file.name) },
      credentials: 'same-origin',
      body: file,
    }).catch(() => null);
    setBusy(false);
    if (input.current) input.current.value = '';
    if (res?.ok) return router.refresh();
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setError(code === 'same_document' ? m.errors.same : code === 'storage_full' ? m.errors.full : res?.status === 413 ? m.errors.size : res?.status === 415 ? m.errors.type : m.errors.generic);
  }

  return (
    <span className="attach-receipt">
      <input ref={input} id={id} type="file" accept={RECEIPT_TYPES.join(',')} className="visually-hidden" onChange={(e) => onPick(e.target.files?.[0])} disabled={busy} />
      <label htmlFor={id} className="btn btn-ghost btn-small" aria-label={`${m.replace}: ${label}`}>
        {busy ? m.replacing : m.replace}
      </label>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
