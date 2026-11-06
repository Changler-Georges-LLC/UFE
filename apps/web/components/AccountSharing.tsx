'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';

export type Sharing = 'private' | 'selected' | 'space';

/**
 * US-034: who sees one of my accounts in the household — only me, the members I name, or everyone.
 * Only shown to the account's owner; the API refuses anyone else.
 */
export function AccountSharing({
  spaceId,
  accountId,
  visibility,
  sharedWith,
  members,
  m,
}: {
  spaceId: string;
  accountId: string;
  visibility: Sharing;
  sharedWith: string[];
  /** The other members of the household. */
  members: { userId: string; email: string }[];
  m: Messages['moneyAccounts']['sharing'];
}) {
  const router = useRouter();
  const id = useId();
  const [choice, setChoice] = useState<Sharing>(visibility);
  const [picked, setPicked] = useState<string[]>(sharedWith);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (choice === 'selected' && picked.length === 0) return setMessage({ ok: false, text: m.errors.pick });
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/accounts/${accountId}/sharing`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(choice === 'selected' ? { visibility: choice, memberIds: picked } : { visibility: choice }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setMessage({ ok: true, text: m.saved });
      return router.refresh();
    }
    setMessage({ ok: false, text: m.errors.generic });
  }

  const options: Sharing[] = ['private', 'selected', 'space'];
  return (
    <form className="card wide-card" onSubmit={submit} noValidate aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.title}</h2>
      <p className="hint-text">{m.lead}</p>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <fieldset className="role-options sharing-options">
        <legend className="visually-hidden">{m.title}</legend>
        {options.map((o) => (
          <label key={o} className="role-option" data-checked={choice === o}>
            <input type="radio" name={`${id}-choice`} value={o} checked={choice === o} onChange={() => setChoice(o)} />
            <span>
              <strong>{m.options[o]}</strong>
              <span className="hint-text block">{m.help[o]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {choice === 'selected' &&
        (members.length === 0 ? (
          <p className="hint-text">{m.noMembers}</p>
        ) : (
          <fieldset className="sharing-members">
            <legend>{m.who}</legend>
            {members.map((mem) => (
              <label key={mem.userId} className="check-field">
                <input
                  type="checkbox"
                  checked={picked.includes(mem.userId)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, mem.userId] : picked.filter((p) => p !== mem.userId))}
                />
                <span>{mem.email}</span>
              </label>
            ))}
          </fieldset>
        ))}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? m.saving : m.save}
      </button>
    </form>
  );
}
