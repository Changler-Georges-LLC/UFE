/** The typed error every API route returns; branch on `code`, never on `message`. */
export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
}

export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: ApiError };

const NETWORK_ERROR: ApiError = { code: 'network_error', message: 'Could not reach the server' };

export function parseError(body: unknown): ApiError {
  if (typeof body === 'object' && body !== null && 'error' in body) {
    const error = (body as { error: unknown }).error;
    if (typeof error === 'object' && error !== null && typeof (error as ApiError).code === 'string') {
      return error as ApiError;
    }
  }
  return { code: 'unexpected_response', message: 'Unexpected response' };
}

/** POST to the API through this origin (Next forwards /v1 to the API). */
export function postJson<T>(path: string, body: unknown, fetchImpl: typeof fetch = fetch): Promise<ApiResult<T>> {
  return sendJson<T>('POST', path, body, fetchImpl);
}

export async function sendJson<T>(
  method: 'POST' | 'PUT',
  path: string,
  body: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetchImpl(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    return { ok: false, status: 0, error: NETWORK_ERROR };
  }
  const json: unknown = await res.json().catch(() => null);
  return res.ok ? { ok: true, status: res.status, data: json as T } : { ok: false, status: res.status, error: parseError(json) };
}
