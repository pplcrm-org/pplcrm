import type { ResultsVerdict } from './canvass-store.types';

export const HTTP_NOT_FOUND = 404;
export const HTTP_GONE = 410;

const HTTP_BAD_REQUEST = 400;
export const HTTP_UNAUTHORIZED = 401;
export const HTTP_FORBIDDEN = 403;
const HTTP_REQUEST_TIMEOUT = 408;
const HTTP_PAYLOAD_TOO_LARGE = 413;
const HTTP_UNPROCESSABLE_CONTENT = 422;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_CLIENT_ERROR_MIN = 400;
const HTTP_CLIENT_ERROR_MAX = 499;
/** Bad request, payload too large, unprocessable content: all three are about the body sent. */
const BODY_REFUSED_STATUSES: ReadonlySet<number> = new Set([
  HTTP_BAD_REQUEST,
  HTTP_PAYLOAD_TOO_LARGE,
  HTTP_UNPROCESSABLE_CONTENT,
]);

export function classifyResultsResponse(res: { ok: boolean; status: number }): ResultsVerdict {
  if (res.ok) return 'accepted';
  const status = res.status;
  if (status === HTTP_UNAUTHORIZED || status === HTTP_FORBIDDEN) return 'session';
  if (status === HTTP_REQUEST_TIMEOUT) return 'retry';
  if (status === HTTP_TOO_MANY_REQUESTS) return 'busy';
  if (BODY_REFUSED_STATUSES.has(status)) return 'body';
  if (status >= HTTP_CLIENT_ERROR_MIN && status <= HTTP_CLIENT_ERROR_MAX) return 'turf';
  return 'retry';
}
