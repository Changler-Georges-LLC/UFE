import 'server-only';
import { cookies } from 'next/headers';

export const SESSION_COOKIE = 'ufe_session';

export interface CurrentSession {
  user: { id: string; email: string; locale: string };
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
