/**
 * Where to go after signing in. Only same-site paths are honoured, so a crafted link cannot send
 * someone to another site after they enter their password.
 */
export function safeNext(value: unknown, fallback = '/inicio'): string {
  if (typeof value !== 'string') return fallback;
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return fallback;
  return value;
}
