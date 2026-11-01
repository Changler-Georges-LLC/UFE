'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { SpaceIcon, type SpaceKind } from '@/components/SpaceIcon';
import { sendJson } from '@/lib/api';
import type { Messages } from '@/lib/i18n';

export interface SwitcherSpace {
  id: string;
  kind: SpaceKind;
  label: string;
  isActive: boolean;
}

/** US-006 / FR-006: changes the session's space in place; no sign-in, no new cookie. */
export function SpaceSwitcher({ spaces, label, m }: { spaces: SwitcherSpace[]; label: string; m: Messages['switcher'] }) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  async function choose(space: SwitcherSpace) {
    if (space.isActive || pending) return;
    setPending(space.id);
    setFailed(false);
    const result = await sendJson('PUT', '/v1/auth/session/space', { spaceId: space.id });
    if (result.ok) {
      router.refresh();
    } else if (result.status === 401) {
      router.replace('/entrar');
    } else {
      setFailed(true);
    }
    setPending(null);
  }

  return (
    <div className="switcher">
      <nav className="space-nav" aria-label={label}>
        {spaces.map((space) => (
          <button
            key={space.id}
            type="button"
            className="space-pill"
            aria-current={space.isActive ? 'true' : undefined}
            aria-busy={pending === space.id}
            disabled={pending !== null}
            onClick={() => choose(space)}
          >
            <SpaceIcon kind={space.kind} />
            {pending === space.id ? m.switching : space.label}
          </button>
        ))}
      </nav>
      {failed && (
        <div className="notice notice-error" role="alert">
          {m.error}
        </div>
      )}
    </div>
  );
}
