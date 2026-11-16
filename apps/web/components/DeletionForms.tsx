'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { PasswordField } from '@/components/PasswordField';
import { sendJson } from '@/lib/api';
import { DELETION_ERRORS } from '@/lib/deletion';
import type { Messages } from '@/lib/i18n';

type M = Messages['deletion'];

function errorText(m: M, code: string, status: number): string {
  if (status === 429) return m.errors.rate_limited;
  const known = DELETION_ERRORS.find((e) => e === code);
  return known ? m.errors[known] : m.errors.generic;
}

/**
 * US-068 / FR-137, FR-138: the last step, the same for an account and for a space — the password, and
 * a box saying the person understands what goes and what stays.
 */
export function ConfirmDeletion({ path, offerId, m, confirmLabel, understand, done }: { path: string; offerId: string; m: M; confirmLabel: string; understand: string; done: string }) {
  const router = useRouter();
  const id = useId();
  const [password, setPassword] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!agreed || busy) return;
    setBusy(true);
    setError(null);
    const result = await sendJson('POST', path, { password, offerId });
    setBusy(false);
    if (result.ok) return router.push(done);
    if (result.status === 401) return router.replace('/entrar');
    setPassword('');
    setError(errorText(m, result.error.code, result.status));
  }

  return (
    <form className="stack" onSubmit={submit}>
      <div className="check-field">
        <input id={id} type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <label htmlFor={id}>{understand}</label>
      </div>
      <PasswordField label={m.password} value={password} onChange={setPassword} autoComplete="current-password" showLabel={m.show} hideLabel={m.hide} />
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn-danger btn-block" disabled={!agreed || password === '' || busy}>
        {busy ? m.working : confirmLabel}
      </button>
    </form>
  );
}

/** While the delay runs, changing one's mind is one button. */
export function CancelDeletion({ m }: { m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function cancel() {
    setBusy(true);
    setFailed(false);
    const res = await fetch('/v1/me/deletion', { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
    setBusy(false);
    if (res?.ok) return router.refresh();
    setFailed(true);
  }

  return (
    <>
      <button type="button" className="btn btn-primary btn-block" onClick={cancel} disabled={busy}>
        {busy ? m.working : m.account.cancel}
      </button>
      {failed && (
        <p className="notice notice-error" role="alert">
          {m.errors.generic}
        </p>
      )}
    </>
  );
}
