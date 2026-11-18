import 'server-only';
import { cookies } from 'next/headers';

export const SESSION_COOKIE = 'ufe_session';

export interface CurrentSession {
  user: { id: string; email: string; locale: string };
  activeSpaceId: string | null;
  expiresAt: string;
}

const apiUrl = () => process.env.API_URL ?? 'http://localhost:4000';

/** Asks the API who the session cookie belongs to. The API is the only authority. */
export async function getCurrentSession(): Promise<CurrentSession | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    const res = await fetch(`${apiUrl()}/v1/auth/session`, {
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
      cache: 'no-store',
    });
    return res.ok ? ((await res.json()) as CurrentSession) : null;
  } catch {
    return null;
  }
}

export interface SpaceSummary {
  id: string;
  kind: 'personal' | 'household' | 'business';
  name: string | null;
  functionalCurrency: string;
  timezone: string;
  role: string;
  isActive: boolean;
}

/** The spaces the signed-in user may read, as the API decides them. */
export async function getSpaces(): Promise<SpaceSummary[]> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return [];
  try {
    const res = await fetch(`${apiUrl()}/v1/spaces`, {
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
      cache: 'no-store',
    });
    return res.ok ? ((await res.json()) as { spaces: SpaceSummary[] }).spaces : [];
  } catch {
    return [];
  }
}

export type ApiGet<T> = { ok: true; data: T } | { ok: false; status: number; error?: { code: string; details?: Record<string, unknown> } };

/** A GET to the API on behalf of the signed-in user. */
export async function apiGet<T>(path: string): Promise<ApiGet<T>> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return { ok: false, status: 401 };
  try {
    const res = await fetch(`${apiUrl()}${path}`, {
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
      cache: 'no-store',
    });
    if (res.ok) return { ok: true, data: (await res.json()) as T };
    // The refusal's code and details, so a page can say why (e.g. a rule set past its review).
    const body = (await res.json().catch(() => null)) as { error?: { code: string; details?: Record<string, unknown> } } | null;
    return { ok: false, status: res.status, ...(body?.error ? { error: body.error } : {}) };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** A POST from the server as the signed-in person; failures are the caller's to ignore or handle. */
export async function apiPost(path: string, body: unknown): Promise<boolean> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return false;
  try {
    const res = await fetch(`${apiUrl()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** A public GET from the server, with no session needed (US-075: the price page is for everyone). */
export async function apiGetPublic<T>(path: string): Promise<ApiGet<T>> {
  try {
    const res = await fetch(`${apiUrl()}${path}`, { cache: 'no-store' });
    return res.ok ? { ok: true, data: (await res.json()) as T } : { ok: false, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** A public POST to the API from the server, with no session attached. */
export async function apiPostPublic<T>(path: string, body: unknown): Promise<ApiGet<T>> {
  try {
    const res = await fetch(`${apiUrl()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    return res.ok ? { ok: true, data: (await res.json()) as T } : { ok: false, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}
