const BASE = 'https://ufe.invalid';

/**
 * Where to go after signing in. Only same-site paths are honoured, so a crafted link cannot send
 * someone to another site after they enter their password.
 *
 * Browsers drop tabs and line breaks from an address and read a backslash as a slash, so "/\t/evil"
 * or "/\\evil" would become "//evil" — another site. Such characters are refused outright, and what
 * is left must still resolve to this site's own origin.
 */
export function safeNext(value: unknown, fallback = '/inicio'): string {
  if (typeof value !== 'string') return fallback;
  if (!value.startsWith('/') || value.startsWith('//')) return fallback;
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return fallback;
  try {
    const url = new URL(value, BASE);
    if (url.origin !== BASE) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
