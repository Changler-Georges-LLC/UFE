import { LOCALES } from '@ufe/shared';
import { describe, expect, it } from 'vitest';
import { parseError, postJson, sendJson } from '@/lib/api';
import { resetOutcome, retryMinutes, signInProblem } from '@/lib/auth-errors';
import { format, MESSAGES, resolveLocale } from '@/lib/i18n';
import { isValidEmail, isValidPassword, isValidSpaceName } from '@/lib/validation';
import { verifyOutcome } from '@/lib/verify-outcome';
import { safeNext } from '@/lib/redirect';

function keys(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix];
  return Object.entries(value).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

function leaves(value: unknown): unknown[] {
  if (typeof value !== 'object' || value === null) return [value];
  return Object.values(value).flatMap(leaves);
}

describe('text files', () => {
  const spanish = keys(MESSAGES.es).sort();

  it.each(LOCALES)('%s has exactly the Spanish keys', (locale) => {
    expect(keys(MESSAGES[locale]).sort()).toEqual(spanish);
  });

  it.each(LOCALES)('%s has no empty strings', (locale) => {
    for (const text of leaves(MESSAGES[locale])) {
      expect(typeof text === 'string' && text.trim().length > 0).toBe(true);
    }
  });

  it('defaults to Spanish for a missing or unknown language', () => {
    expect(resolveLocale(undefined)).toBe('es');
    expect(resolveLocale('de')).toBe('es');
    expect(resolveLocale('fr')).toBe('fr');
  });

  it('fills placeholders', () => {
    expect(format('Hola {email}', { email: 'a@b.do' })).toBe('Hola a@b.do');
  });
});

describe('client validation mirrors the API', () => {
  it.each([
    ['maria@example.com', true],
    ['  maria@example.com ', true],
    ['maria@', false],
    ['no-at-sign.com', false],
  ])('email %s -> %s', (email, ok) => {
    expect(isValidEmail(email)).toBe(ok);
  });

  it.each([
    ['clave-segura-2026', true],
    ['corta', false],
    [' '.repeat(12), false],
    ['x'.repeat(129), false],
  ])('password %s -> %s', (password, ok) => {
    expect(isValidPassword(password)).toBe(ok);
  });
});

describe('API client', () => {
  const respond = (status: number, body: unknown): typeof fetch =>
    (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

  it('returns data on success', async () => {
    const result = await postJson('/v1/x', {}, respond(202, { status: 'verification_pending' }));
    expect(result).toEqual({ ok: true, status: 202, data: { status: 'verification_pending' } });
  });

  it('returns the typed error on failure', async () => {
    const body = { error: { code: 'verification_token_expired', message: 'expired' } };
    const result = await postJson('/v1/x', {}, respond(410, body));
    expect(result).toEqual({ ok: false, status: 410, error: body.error });
  });

  it('reports a network failure as its own code', async () => {
    const failing = (async () => {
      throw new TypeError('offline');
    }) as typeof fetch;
    const result = await postJson('/v1/x', {}, failing);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.code).toBe('network_error');
  });

  it('does not trust a malformed error body', () => {
    expect(parseError({ nope: true }).code).toBe('unexpected_response');
  });
});

describe('verification page outcome', () => {
  it.each([
    [{ ok: true as const, status: 200, data: { status: 'verified' } }, 'verified'],
    [{ ok: true as const, status: 200, data: { status: 'already_verified' } }, 'already'],
    [{ ok: false as const, status: 410, error: { code: 'verification_token_expired', message: '' } }, 'expired'],
    [{ ok: false as const, status: 400, error: { code: 'verification_token_invalid', message: '' } }, 'invalid'],
    [{ ok: false as const, status: 0, error: { code: 'network_error', message: '' } }, 'error'],
  ])('maps %o to %s', (result, expected) => {
    expect(verifyOutcome(result)).toBe(expected);
  });
});

describe('sign-in errors', () => {
  const err = (code: string, details?: unknown) => ({ code, message: '', details });

  it.each([
    ['invalid_credentials', { kind: 'invalid' }],
    ['email_not_verified', { kind: 'not_verified' }],
    ['internal_error', { kind: 'generic' }],
  ])('%s -> %o', (code, expected) => {
    expect(signInProblem(err(code))).toEqual(expected);
  });

  it('turns the retry delay into whole minutes', () => {
    expect(signInProblem(err('rate_limited', { retryAfterSeconds: 900 }))).toEqual({ kind: 'rate_limited', minutes: 15 });
    expect(retryMinutes(err('rate_limited', { retryAfterSeconds: 61 }))).toBe(2);
    expect(retryMinutes(err('rate_limited'), 60)).toBe(60);
  });

  it.each([
    [null, 'done'],
    [err('reset_token_expired'), 'expired'],
    [err('reset_token_invalid'), 'invalid'],
    [err('network_error'), 'error'],
  ])('reset %o -> %s', (error, expected) => {
    expect(resetOutcome(error)).toBe(expected);
  });
});

describe('household name', () => {
  it.each([
    ['Casa Peralta', true],
    ['  Casa  ', true],
    ['   ', false],
    ['', false],
    ['x'.repeat(80), true],
    ['x'.repeat(81), false],
  ])('%j -> %s', (name, ok) => {
    expect(isValidSpaceName(name)).toBe(ok);
  });
});

describe('API client methods', () => {
  it('sends PUT with a JSON body', async () => {
    let seen: { method?: string; body?: unknown } = {};
    const capture = (async (_url: string, init?: RequestInit) => {
      seen = { method: init?.method, body: init?.body };
      return new Response(JSON.stringify({ activeSpaceId: 'x' }), { status: 200 });
    }) as typeof fetch;
    const result = await sendJson('PUT', '/v1/auth/session/space', { spaceId: 'x' }, capture);
    expect(seen).toEqual({ method: 'PUT', body: JSON.stringify({ spaceId: 'x' }) });
    expect(result).toEqual({ ok: true, status: 200, data: { activeSpaceId: 'x' } });
  });
});

describe('where to go after signing in', () => {
  it.each([
    ['/invitacion?token=abc', '/invitacion?token=abc'],
    ['/inicio', '/inicio'],
    [undefined, '/inicio'],
    [['/a', '/b'], '/inicio'],
    ['https://evil.example', '/inicio'],
    ['//evil.example', '/inicio'],
    ['/\\evil.example', '/inicio'],
    ['javascript:alert(1)', '/inicio'],
  ])('%j -> %s', (value, expected) => {
    expect(safeNext(value)).toBe(expected);
  });
});
