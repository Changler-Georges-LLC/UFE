'use client';

import { forgetDevice } from '@/lib/native';
import type { Locale } from '@ufe/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { postJson } from '@/lib/api';
import { format, type Messages } from '@/lib/i18n';

export interface InvitationPreview {
  email: string;
  role: 'administrator' | 'contributor' | 'viewer' | 'professional';
  spaceKind: 'personal' | 'household' | 'business';
  spaceName: string | null;
  inviterEmail: string;
  expiresAt: string;
  state: 'pending' | 'expired' | 'accepted' | 'declined' | 'revoked';
}

type Props = {
  token: string | null;
  invitation: InvitationPreview | null;
  signedInEmail: string | null;
  locale: Locale;
  m: Messages['invitation'];
  roles: Messages['members']['roles'];
  spaceKinds: Messages['spaceKinds'];
};

export function InvitationCard({ token, invitation, signedInEmail, locale, m, roles, spaceKinds }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState<'accept' | 'decline' | 'signout' | null>(null);
  const [declined, setDeclined] = useState(false);
  const [failed, setFailed] = useState(false);
  // US-079: the space went to Gratis after the invitation was sent — say so, rather than a generic failure.
  const [onGratis, setOnGratis] = useState(false);

  if (!token || !invitation) {
    return <Notice tone="orange" title={m.invalidTitle} body={m.invalidBody} home={m.goHome} />;
  }
  if (declined || invitation.state === 'declined') {
    return <Notice tone="blue" title={m.declinedTitle} body={m.declinedBody} home={m.goHome} />;
  }
  if (invitation.state !== 'pending') {
    const copy = {
      accepted: { title: m.acceptedTitle, body: m.acceptedBody },
      expired: { title: m.expiredTitle, body: m.expiredBody },
      revoked: { title: m.revokedTitle, body: m.revokedBody },
    }[invitation.state];
    return <Notice tone="orange" title={copy.title} body={copy.body} home={m.goHome} />;
  }

  const space = invitation.spaceName ?? spaceKinds[invitation.spaceKind];
  const kind = invitation.spaceKind === 'business' ? m.kinds.business : m.kinds.household;
  const expires = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, {
    dateStyle: 'long',
    timeZone: 'America/Santo_Domingo',
  }).format(new Date(invitation.expiresAt));
  const here = `/invitacion?token=${encodeURIComponent(token)}`;
  const isInvitee = signedInEmail === invitation.email;

  async function respond(action: 'accept' | 'decline') {
    setBusy(action);
    setFailed(false);
    const result = await postJson(`/v1/invitations/${action}`, { token });
    if (result.ok) {
      if (action === 'accept') {
        router.push('/inicio');
        router.refresh();
        return;
      }
      setDeclined(true);
    } else {
      // A state change since the page loaded (expired, cancelled) is shown by reloading it.
      if (result.status === 409 || result.status === 410) router.refresh();
      else if (result.error.code === 'plan_required') setOnGratis(true);
      else setFailed(true);
    }
    setBusy(null);
  }

  async function signOut() {
    setBusy('signout');
    await fetch('/v1/auth/session', { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
    await forgetDevice();
    router.refresh();
    setBusy(null);
  }

  return (
    <section className="card" aria-labelledby="invitation-title">
      <div className={`badge ${invitation.spaceKind === 'business' ? 'badge-orange' : 'badge-blue'}`} aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M3 7l9 6 9-6" />
        </svg>
      </div>
      <h1 id="invitation-title">{format(m.title, { space })}</h1>
      <p>{format(m.lead, { inviter: invitation.inviterEmail, kind, role: roles[invitation.role].toLowerCase() })}</p>
      <p className="hint-text">
        {format(m.forEmail, { email: invitation.email })} · {format(m.expires, { date: expires })}
      </p>
      <div className="notice notice-info">{m.nothingYet}</div>

      {failed && (
        <div className="notice notice-error" role="alert">
          {m.error}
        </div>
      )}
      {onGratis && (
        <div className="notice notice-info" role="alert">
          {m.onGratis}
        </div>
      )}

      {isInvitee ? (
        <button type="button" className="btn btn-accent btn-block" onClick={() => respond('accept')} disabled={busy !== null}>
          {busy === 'accept' ? m.accepting : m.accept}
        </button>
      ) : signedInEmail ? (
        <>
          <div className="notice notice-error" role="status">
            {format(m.mismatch, { invited: invitation.email, current: signedInEmail })}
          </div>
          <button type="button" className="btn btn-primary btn-block" onClick={signOut} disabled={busy !== null}>
            {m.signOut}
          </button>
        </>
      ) : (
        <>
          <Link href={`/entrar?next=${encodeURIComponent(here)}`} className="btn btn-accent btn-block">
            {m.signInToAccept}
          </Link>
          <Link href="/registro" className="btn btn-ghost btn-block">
            {m.register}
          </Link>
          <p className="hint-text">{format(m.registerHint, { email: invitation.email })}</p>
        </>
      )}

      <button type="button" className="btn btn-ghost btn-block" onClick={() => respond('decline')} disabled={busy !== null}>
        {busy === 'decline' ? m.declining : m.decline}
      </button>
    </section>
  );
}

function Notice({ tone, title, body, home }: { tone: 'orange' | 'blue'; title: string; body: string; home: string }) {
  return (
    <section className="card" aria-labelledby="invitation-title" aria-live="polite">
      <div className={`badge badge-${tone}`} aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v6M12 17h.01" />
        </svg>
      </div>
      <h1 id="invitation-title">{title}</h1>
      <p>{body}</p>
      <Link href="/" className="btn btn-ghost btn-block">
        {home}
      </Link>
    </section>
  );
}
