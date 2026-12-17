import type { HttpFetch } from './tickets-jira.js';

/**
 * Node's fetch with a time limit and errors a person can read. Redirects are not followed: a tracker's API does not
 * redirect, so one means the address is wrong, and following it could carry the sign-in somewhere else.
 */
export function httpFetch(timeoutMs = 30_000, base: typeof fetch = fetch): HttpFetch {
  return async (url, init) => {
    try {
      const r = await base(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      const text = await r.text();
      return { status: r.status, ok: r.ok, text: async () => text };
    } catch (e) {
      const err = e as Error & { cause?: { code?: string; message?: string } };
      const why = err.name === 'TimeoutError' ? `no answer in ${Math.round(timeoutMs / 1000)} seconds` : err.cause?.code ?? err.cause?.message ?? err.message;
      throw new Error(`Could not reach ${new URL(url).host} (${why}).`);
    }
  };
}
