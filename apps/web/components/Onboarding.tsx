'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { ONBOARDING_PATHS, type OnboardingPath, type OnboardingStep } from '@/lib/onboarding';

type M = Messages['onboarding'];

async function post(url: string, body: unknown) {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) }).catch(() => null);
}

/** Step one: who the money is for. A household or business is made here and becomes the active space. */
export function PathChooser({ m }: { m: M }) {
  const router = useRouter();
  const ids = { path: useId(), name: useId() };
  const [path, setPath] = useState<OnboardingPath>('personal');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (path !== 'personal' && !name.trim()) return setError(m.errors.space_name_required);
    setBusy(true);
    const res = await post('/v1/onboarding/start', { path, ...(path !== 'personal' ? { spaceName: name.trim() } : {}) });
    setBusy(false);
    if (res?.ok) return router.refresh();
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setError((code && m.errors[code as keyof typeof m.errors]) || m.errors.generic);
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <fieldset className="path-choices">
        <legend className="visually-hidden">{m.stepNames.path}</legend>
        {ONBOARDING_PATHS.map((p) => (
          <label key={p} className={`path-choice ${path === p ? 'path-choice-on' : ''}`} htmlFor={`${ids.path}-${p}`}>
            <input id={`${ids.path}-${p}`} type="radio" name={ids.path} checked={path === p} onChange={() => setPath(p)} />
            <span className="person-name">{m.paths[p].title}</span>
            <span className="hint-text">{m.paths[p].help}</span>
          </label>
        ))}
      </fieldset>
      {path !== 'personal' && (
        <div className="field">
          <label htmlFor={ids.name}>{m.spaceName}</label>
          <div className="input-row">
            <input id={ids.name} maxLength={80} autoComplete="off" placeholder={m.spaceNameHint[path]} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        </div>
      )}
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? m.starting : m.start}
      </button>
    </form>
  );
}

/** FR-120: moving between steps; the server keeps the step, so leaving and returning continues here. */
export function StepNav({ next, back, nextLabel, skip, m }: { next: OnboardingStep | null; back: OnboardingStep | null; nextLabel: string; skip?: boolean; m: M }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function go(step: OnboardingStep) {
    setError(null);
    setBusy(true);
    const res = await post('/v1/onboarding/step', { step });
    setBusy(false);
    if (res?.ok) return router.refresh();
    setError(m.errors.generic);
  }
  async function later() {
    setBusy(true);
    await post('/v1/onboarding/dismiss', {});
    router.push('/inicio');
    router.refresh();
  }

  return (
    <div className="stack">
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <div className="settle-actions">
        {next && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => go(next)}>
            {busy ? m.working : nextLabel}
          </button>
        )}
        {skip && next && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => go(next)}>
            {m.skip}
          </button>
        )}
        {back && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => go(back)}>
            {m.back}
          </button>
        )}
      </div>
      <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={later}>
        {m.later}
      </button>
    </div>
  );
}

/** Before starting: someone who only wants to look around can leave onboarding. */
export function NotNow({ m }: { m: M }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className="btn btn-ghost btn-small"
      onClick={async () => {
        await post('/v1/onboarding/dismiss', {});
        router.push('/inicio');
        router.refresh();
      }}
    >
      {m.later}
    </button>
  );
}
