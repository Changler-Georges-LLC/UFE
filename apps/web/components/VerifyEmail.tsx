'use client';

import Link from 'next/link';
import { useState } from 'react';
import { postJson } from '@/lib/api';
import type { Messages } from '@/lib/i18n';
import { verifyOutcome, type VerifyOutcome } from '@/lib/verify-outcome';

type Props = { token: string | null; m: Messages['verify'] };

/**
 * Verification waits for a tap instead of firing on page load, so a mail scanner
 * that opens the link cannot confirm the account on the owner's behalf.
 */
export function VerifyEmail({ token, m }: Props) {
  const [outcome, setOutcome] = useState<VerifyOutcome | null>(null);
  const [working, setWorking] = useState(false);
  const [resent, setResent] = useState<'idle' | 'sending' | 'sent'>('idle');

  if (!token) {
    return (
      <Panel tone="orange" title={m.invalidTitle} body={m.missingToken}>
        <Link href="/registro" className="btn btn-ghost btn-block">
          {m.registerAgain}
        </Link>
      </Panel>
    );
  }

  async function confirm() {
    setWorking(true);
    setOutcome(verifyOutcome(await postJson<{ status: string }>('/v1/auth/verify', { token })));
    setWorking(false);
  }

  async function resend() {
    setResent('sending');
    await postJson('/v1/auth/verification/resend', { token });
    setResent('sent');
  }

  switch (outcome) {
    case 'verified':
      return (
        <Panel tone="green" title={m.successTitle} body={m.successBody}>
          <Link href="/entrar" className="btn btn-primary btn-block">
            {m.signIn}
          </Link>
        </Panel>
      );
    case 'already':
      return (
        <Panel tone="green" title={m.alreadyTitle} body={m.alreadyBody}>
          <Link href="/entrar" className="btn btn-primary btn-block">
            {m.signIn}
          </Link>
        </Panel>
      );
    case 'expired':
      return (
        <Panel tone="orange" title={m.expiredTitle} body={m.expiredBody}>
          <div role="status">{resent === 'sent' && <div className="notice notice-ok">{m.expiredSent}</div>}</div>
          {resent !== 'sent' && (
            <button type="button" className="btn btn-primary btn-block" onClick={resend} disabled={resent === 'sending'}>
              {m.expiredResend}
            </button>
          )}
        </Panel>
      );
    case 'invalid':
      return (
        <Panel tone="orange" title={m.invalidTitle} body={m.invalidBody}>
          <Link href="/registro" className="btn btn-ghost btn-block">
            {m.registerAgain}
          </Link>
        </Panel>
      );
    default:
      return (
        <Panel tone="blue" title={m.title} body={m.lead}>
          {outcome === 'error' && (
            <div className="notice notice-error" role="alert">
              {m.error}
            </div>
          )}
          <button type="button" className="btn btn-accent btn-block" onClick={confirm} disabled={working}>
            {working ? m.working : m.button}
          </button>
        </Panel>
      );
  }
}

const ICONS = {
  blue: <path d="M4 12l5 5L20 6" />,
  green: <path d="M4 12l5 5L20 6" />,
  orange: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6M12 17h.01" />
    </>
  ),
};

function Panel({
  tone,
  title,
  body,
  children,
}: {
  tone: 'blue' | 'green' | 'orange';
  title: string;
  body: string;
  children?: React.ReactNode;
}) {
  return (
    <section className="card" aria-labelledby="verify-title" aria-live="polite">
      <div className={`badge badge-${tone}`} aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          {ICONS[tone]}
        </svg>
      </div>
      <h1 id="verify-title">{title}</h1>
      <p>{body}</p>
      {children}
    </section>
  );
}
