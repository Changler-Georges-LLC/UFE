'use client';

import { useState } from 'react';
import { PasswordField } from '@/components/PasswordField';
import { sendJson } from '@/lib/api';
import type { Messages } from '@/lib/i18n';
import { isValidPassword } from '@/lib/validation';

type M = Messages['settings']['password'];

/** US-070: a new password from inside — the current one first; other devices are signed out. */
export function ChangePasswordForm({ m }: { m: M }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(false);
    if (!isValidPassword(next)) return setError(m.errors.weak);
    setBusy(true);
    const result = await sendJson('POST', '/v1/auth/password/change', { currentPassword: current, newPassword: next });
    setBusy(false);
    if (result.ok) {
      setCurrent('');
      setNext('');
      return setDone(true);
    }
    const code = result.error.code;
    setError(result.status === 429 ? m.errors.limited : code === 'wrong_password' ? m.errors.wrong : code === 'same_password' ? m.errors.same : m.errors.generic);
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <PasswordField label={m.current} value={current} onChange={setCurrent} autoComplete="current-password" showLabel={m.show} hideLabel={m.hide} />
      <PasswordField label={m.next} value={next} onChange={setNext} autoComplete="new-password" showLabel={m.show} hideLabel={m.hide} hint={m.hint} />
      <div role="status">{done && <p className="notice notice-ok">{m.done}</p>}</div>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn-primary btn-block" disabled={busy || current === '' || next === ''}>
        {busy ? m.saving : m.save}
      </button>
    </form>
  );
}
