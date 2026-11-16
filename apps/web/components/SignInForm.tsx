'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import { PasswordField } from '@/components/PasswordField';
import { postJson } from '@/lib/api';
import { signInProblem, type SignInProblem } from '@/lib/auth-errors';
import { format, type Messages } from '@/lib/i18n';

export function SignInForm({ m, next = '/inicio' }: { m: Messages['signIn']; next?: string }) {
  const router = useRouter();
  const emailId = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<SignInProblem | { kind: 'missing' } | null>(null);
  const [resent, setResent] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResent(false);
    if (!email.trim() || !password) {
      setProblem({ kind: 'missing' });
      return;
    }
    setSubmitting(true);
    const result = await postJson('/v1/auth/session', { email: email.trim(), password });
    setSubmitting(false);
    if (result.ok) {
      // `next` was checked on the server to be a path on this site.
      router.replace(next);
      router.refresh();
      return;
    }
    setProblem(signInProblem(result.error));
  }

  async function resend() {
    await postJson('/v1/auth/verification/resend', { email: email.trim() });
    setResent(true);
  }

  const message = (() => {
    switch (problem?.kind) {
      case 'invalid':
        return m.errors.invalid;
      case 'not_verified':
        return m.errors.notVerified;
      case 'rate_limited':
        return format(m.errors.rateLimited, { minutes: String(problem.minutes) });
      case 'missing':
        return m.errors.missing;
      case 'generic':
        return m.errors.generic;
      default:
        return null;
    }
  })();

  return (
    <form className="card" onSubmit={onSubmit} noValidate>
      <h1>{m.title}</h1>
      <p>{m.lead}</p>

      {message && (
        <div className="notice notice-error" role="alert">
          {message}
          {problem?.kind === 'not_verified' && !resent && (
            <>
              {' '}
              <button type="button" className="link-button" onClick={resend}>
                {m.errors.resend}
              </button>
            </>
          )}
        </div>
      )}
      <div role="status">{resent && <div className="notice notice-ok">{m.errors.resent}</div>}</div>

      <div className="field">
        <label htmlFor={emailId}>{m.email}</label>
        <div className="input-row">
          <input
            id={emailId}
            type="email"
            name="email"
            autoComplete="username"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
      </div>

      <PasswordField
        label={m.password}
        value={password}
        onChange={setPassword}
        autoComplete="current-password"
        showLabel={m.show}
        hideLabel={m.hide}
      />

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>

      <div className="card-links">
        <Link href="/recuperar">{m.forgot}</Link>
        <span>
          {m.noAccount} <Link href="/registro">{m.register}</Link>
        </span>
      </div>
    </form>
  );
}
