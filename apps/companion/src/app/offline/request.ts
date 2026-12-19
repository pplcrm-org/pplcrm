/**
 * Every companion request goes through here, so that each one has a time limit.
 *
 * A phone with a weak signal often accepts a request and never answers it. Without a limit the
 * app waits for ever and never reports that there is no connection. `navigator.onLine` does not
 * help: it stays true on a weak signal and on a Wi-Fi network with no internet access.
 */

export const REQUEST_TIMEOUT_MS = 15_000;
/** A batch of results is applied one by one on the server, and the edge waits 30 seconds for it. */
export const RESULTS_TIMEOUT_MS = 35_000;
/** Requests made while the volunteer waits for the shift to end. */
export const SIGN_OFF_TIMEOUT_MS = 5_000;

/** Wait between attempts. The last value repeats until an attempt succeeds. */
export const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000] as const;

const HTTP_REQUEST_TIMEOUT = 408;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_CLIENT_ERROR_MIN = 400;
const HTTP_CLIENT_ERROR_MAX = 499;

/** No usable answer arrived: no connection, the time limit passed, or something else answered. */
export class NoConnectionError extends Error {}

export interface Reply {
  ok: boolean;
  status: number;
  /** Parsed JSON. Always an object when `ok`; may be null otherwise. */
  body: unknown;
}

/** `failures` = how many attempts have failed so far, counting from 1. */
export function retryDelayMs(failures: number): number {
  const index = Math.min(Math.max(failures, 1), RETRY_DELAYS_MS.length) - 1;
  return RETRY_DELAYS_MS[index] ?? RETRY_DELAYS_MS[0];
}

/** Whether the same request may succeed later. Any other 4xx answer will not change by itself. */
export function isRetryableStatus(status: number): boolean {
  if (status === HTTP_REQUEST_TIMEOUT || status === HTTP_TOO_MANY_REQUESTS) return true;
  return status < HTTP_CLIENT_ERROR_MIN || status > HTTP_CLIENT_ERROR_MAX;
}

/**
 * Send one request and read its JSON answer, both inside the time limit.
 *
 * Throws `NoConnectionError` when no answer from pplCRM arrived. That includes a success status
 * without JSON, which is what a Wi-Fi sign-in page returns.
 */
export async function request(url: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Reply> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new NoConnectionError('The request took too long.'));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([readReply(url, { ...init, signal: controller.signal }), timeUp]);
  } catch (err: unknown) {
    throw err instanceof NoConnectionError ? err : new NoConnectionError('No connection.');
  } finally {
    clearTimeout(timer);
  }
}

async function readReply(url: string, init: RequestInit): Promise<Reply> {
  const res = await fetch(url, init);
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // Not JSON, or the connection was lost while reading. Handled below for a success status.
  }
  if (res.ok && (body == null || typeof body !== 'object')) throw new NoConnectionError('No readable answer.');
  return { ok: res.ok, status: res.status, body };
}
