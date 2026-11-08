'use client';

import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import type { AttachmentTarget } from '@/lib/documents';
import type { Messages } from '@/lib/i18n';
import { RECEIPT_TYPES, uploadDocument } from '@/lib/spending';

type M = Messages['library'];

const PATHS: Record<AttachmentTarget, string> = { entry: 'entries', obligation: 'obligations', asset: 'assets' };

/** US-064: a document for an entry, an obligation or an asset — with what it is and, if it expires, when (FR-126). */
export function AttachToTarget({ spaceId, kind, targetId, m }: { spaceId: string; kind: AttachmentTarget; targetId: string; m: M }) {
  const router = useRouter();
  const ids = { file: useId(), label: useId(), expires: useId() };
  const input = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState('');
  const [expires, setExpires] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPick(file: File | undefined) {
    if (!file) return;
    setError(null);
    setBusy(true);
    const result = await uploadDocument(`/v1/spaces/${spaceId}/${PATHS[kind]}/${targetId}/attachments`, file, {
      ...(label.trim() ? { 'x-label': encodeURIComponent(label.trim()) } : {}),
      ...(expires ? { 'x-expires-on': expires } : {}),
    });
    setBusy(false);
    if (input.current) input.current.value = '';
    if (result === 'ok') {
      setLabel('');
      setExpires('');
      return router.refresh();
    }
    setError(result === 'type' ? m.errors.type : result === 'size' ? m.errors.size : result === 'full' ? m.errors.full : m.errors.generic);
  }

  return (
    <div className="stack">
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.label}>{m.attach.label}</label>
          <div className="input-row">
            <input id={ids.label} maxLength={80} autoComplete="off" placeholder={m.attach.labelHint} value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.expires}>{m.attach.expires}</label>
          <div className="input-row">
            <input id={ids.expires} type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
          </div>
        </div>
      </div>
      <input ref={input} id={ids.file} type="file" accept={RECEIPT_TYPES.join(',')} className="visually-hidden" onChange={(e) => onPick(e.target.files?.[0])} disabled={busy} />
      <label htmlFor={ids.file} className="btn btn-primary">
        {busy ? m.attach.uploading : m.attach.pick}
      </label>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** FR-126: set, change or clear when a document expires. */
export function ExpiryControl({ spaceId, attachmentId, expiresOn, m }: { spaceId: string; attachmentId: string; expiresOn: string | null; m: M }) {
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState(expiresOn ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function save(next: string | null) {
    setBusy(true);
    setError(false);
    const res = await fetch(`/v1/spaces/${spaceId}/attachments/${attachmentId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ expiresOn: next }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(true);
    if (next === null) setValue('');
    router.refresh();
  }

  return (
    <span className="expiry-control">
      <label htmlFor={id} className="visually-hidden">
        {m.expiry}
      </label>
      <input id={id} type="date" value={value} onChange={(e) => setValue(e.target.value)} disabled={busy} />
      <button type="button" className="btn btn-ghost btn-small" disabled={busy || !value || value === expiresOn} onClick={() => save(value)}>
        {busy ? m.saving : m.setExpiry}
      </button>
      {expiresOn && (
        <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => save(null)}>
          {m.clearExpiry}
        </button>
      )}
      {error && (
        <span className="error" role="alert">
          {m.errors.generic}
        </span>
      )}
    </span>
  );
}
