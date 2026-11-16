'use client';

import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { RECEIPT_TYPES, uploadReceipt } from '@/lib/spending';

/** Attach a receipt to a purchase already recorded: pick the file, it uploads straight away. */
export function AttachReceipt({
  spaceId,
  spendId,
  label,
  m,
}: {
  spaceId: string;
  spendId: string;
  label: string;
  m: Messages['spending']['recent'];
}) {
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPick(file: File | undefined) {
    if (!file) return;
    setError(null);
    setBusy(true);
    const result = await uploadReceipt(spaceId, spendId, file);
    setBusy(false);
    if (input.current) input.current.value = '';
    if (result === 'ok') return router.refresh();
    setError(result === 'type' ? m.errors.type : result === 'size' ? m.errors.size : result === 'full' ? m.errors.full : m.errors.generic);
  }

  return (
    <span className="attach-receipt">
      <input
        ref={input}
        id={id}
        type="file"
        accept={RECEIPT_TYPES.join(',')}
        className="visually-hidden"
        onChange={(e) => onPick(e.target.files?.[0])}
        disabled={busy}
      />
      <label htmlFor={id} className="btn btn-ghost btn-small" aria-label={`${m.attach}: ${label}`}>
        {busy ? m.attaching : m.attach}
      </label>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
