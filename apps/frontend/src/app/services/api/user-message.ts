import { JSendServerError } from '../../../../../../libs/common/src';
import { TRPCClientError } from '@trpc/client';

import { ApiError, NoReplyError } from './api-error';

/** Shown when a request never got a response from the backend and the browser IS online. */
export const SERVER_UNREACHABLE_MESSAGE = 'We can’t reach pplCRM. Check your connection and try again.';

/** A read that failed while the browser is offline. */
export const OFFLINE_MESSAGE = 'You’re offline. Reconnect to continue.';

/** A write that got no reply. It may or may not have reached the server, so neither is claimed. */
export const WRITE_UNCONFIRMED_MESSAGE = 'We couldn’t confirm that this went through. Check before trying again.';

/** The same, when the browser knows it is offline. */
export const OFFLINE_WRITE_UNCONFIRMED_MESSAGE =
  'You’re offline. We couldn’t confirm that this went through. Reconnect and check before trying again.';

/**
 * What to say about a request that got no reply. `mayHaveChanged` is true when the server could have
 * changed something before the connection was lost.
 */
export function noReplyMessage(mayHaveChanged: boolean): string {
  if (mayHaveChanged) return isBrowserOffline() ? OFFLINE_WRITE_UNCONFIRMED_MESSAGE : WRITE_UNCONFIRMED_MESSAGE;
  return isBrowserOffline() ? OFFLINE_MESSAGE : SERVER_UNREACHABLE_MESSAGE;
}

/** `navigator` is absent under SSR/tests; assume online so we never invent an offline message. */
export function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * True when the request never produced a server-authored error: the backend is down/unreachable or
 * the client is offline. A tRPC error that actually came from the server always carries a `data`
 * payload with a code; a fetch-level failure (or an edge backend-down 503 with a non-tRPC body)
 * does not. Says nothing about the session — callers must NOT treat this as a sign-out signal.
 *
 * Caveat the wrapper chain creates: when our errorLink emits an ApiError, tRPC's client re-wraps
 * it into a fresh TRPCClientError with no `data`, keeping the original as `cause`. So a missing
 * `data` on the outer error proves nothing by itself — only a chain with no server-authored error
 * anywhere in it means the server never answered.
 */
export function isServerUnreachable(error: unknown): boolean {
  if (error instanceof ApiError) return isServerUnreachable(error.originalError);
  return error instanceof TRPCClientError && !hasServerAuthoredError(error, 0);
}

const MAX_CAUSE_DEPTH = 5;

/** Walks cause/originalError links looking for a tRPC error that carries a server `data` payload. */
function hasServerAuthoredError(error: unknown, depth: number): boolean {
  if (depth > MAX_CAUSE_DEPTH || error == null) return false;
  if (error instanceof TRPCClientError && error.data != null) return true;
  if (error instanceof ApiError) return hasServerAuthoredError(error.originalError, depth + 1);
  if (error instanceof Error) return hasServerAuthoredError(error.cause, depth + 1);
  return false;
}

/** The message the tRPC error link already chose for this failure, if it passed through that link. */
function findNoReplyMessage(error: unknown, depth: number): string | null {
  if (depth > MAX_CAUSE_DEPTH || error == null) return null;
  if (error instanceof NoReplyError) return error.message;
  if (error instanceof ApiError) return findNoReplyMessage(error.originalError, depth + 1);
  if (error instanceof Error) return findNoReplyMessage(error.cause, depth + 1);
  return null;
}

/**
 * The tRPC error code the server authored for this failure ('CONFLICT', 'NOT_FOUND', …), or null
 * when no server-authored code exists anywhere in the wrapper chain. Callers branch on THIS,
 * never on message text: copy edits and production message sanitization must not change client
 * behaviour, and a message match silently breaks when either happens.
 */
export function getServerErrorCode(error: unknown): string | null {
  return findServerErrorField(error, 'code', 0);
}

/** The `reason` some server errors carry next to their code, for telling apart errors that share one. */
export function getServerErrorReason(error: unknown): string | null {
  return findServerErrorField(error, 'reason', 0);
}

/** The server's code for a failure it did not expect. Its message is generic, so the reference is added. */
const UNEXPECTED_SERVER_ERROR_CODE = 'INTERNAL_SERVER_ERROR';

/** The ids the server issues or accepts (apps/backend/src/app/lib/request-id.ts). Nothing else is shown. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * The id the server gave the failed request, or null. The same id is on the server's log lines for
 * that request (`reqId`) and in the `x-request-id` response header.
 */
export function getServerRequestId(error: unknown): string | null {
  const id = findServerErrorField(error, 'requestId', 0);
  return id !== null && SAFE_REQUEST_ID.test(id) ? id : null;
}

/**
 * `message` followed by "Reference: <id>", for an unexpected server error only, so that the person
 * can quote the id to support. Every other error keeps its message: it already says what to do.
 */
export function withSupportReference(message: string, error: unknown): string {
  if (getServerErrorCode(error) !== UNEXPECTED_SERVER_ERROR_CODE) return message;
  const id = getServerRequestId(error);
  // Already added by the tRPC error link when the same failure is reported a second time.
  if (id === null || message.includes(id)) return message;
  const sentence = /[.!?]$/.test(message) ? message : `${message}.`;
  return `${sentence} Reference: ${id}`;
}

/** The server's codes for a fault of its own, or for "slow down": neither is an answer about a link. */
const TEMPORARY_ERROR_CODES: ReadonlySet<string> = new Set([
  'INTERNAL_SERVER_ERROR',
  'BAD_GATEWAY',
  'SERVICE_UNAVAILABLE',
  'GATEWAY_TIMEOUT',
  'TIMEOUT',
  'TOO_MANY_REQUESTS',
]);

/**
 * For a page opened from an emailed link: true when the request failed without the server judging the
 * link, so the same link may work in a moment. False when the server refused the link.
 */
export function isTemporaryFailure(error: unknown): boolean {
  const code = getServerErrorCode(error);
  return code === null || TEMPORARY_ERROR_CODES.has(code);
}

function findServerErrorField(error: unknown, field: 'code' | 'reason' | 'requestId', depth: number): string | null {
  if (depth > MAX_CAUSE_DEPTH || error == null) return null;
  if (error instanceof TRPCClientError) {
    const value = (error.data as Partial<Record<typeof field, unknown>> | undefined)?.[field];
    if (typeof value === 'string') return value;
  }
  if (error instanceof ApiError) return findServerErrorField(error.originalError, field, depth + 1);
  if (error instanceof Error) return findServerErrorField(error.cause, field, depth + 1);
  return null;
}

/**
 * Returns a message that is safe to show to the user.
 *
 * Server errors (tRPC / JSend) are already sanitized by the backend, so their
 * message is shown as-is. The exception is a fault the server did not expect: its
 * text is the same general sentence for every request, so the caller's fallback,
 * which says what failed, is shown with the support reference. A plain `new Error('…')` is app-authored copy and
 * passes through too. Anything else (TypeError, DOMException, third-party
 * errors) would leak internals into the UI, so the caller's fallback is shown
 * instead — the full error still goes to the console via the usual handlers.
 */
export function getUserErrorMessage(error: unknown, fallback: string): string {
  // A raw fetch failure would surface as browser-speak ("Failed to fetch") — translate it, and
  // name the actual cause when the browser already knows the connection is down.
  if (isServerUnreachable(error)) {
    return findNoReplyMessage(error, 0) ?? noReplyMessage(false);
  }
  if (error instanceof ApiError || error instanceof TRPCClientError) {
    if (fallback && getServerErrorCode(error) === UNEXPECTED_SERVER_ERROR_CODE) {
      return withSupportReference(fallback, error);
    }
    return error.message || fallback;
  }
  if (error instanceof JSendServerError) {
    return error.messageText || fallback;
  }
  if (error instanceof Error && error.constructor === Error && error.message) {
    return error.message;
  }
  return fallback;
}

/** The HTTP status a tRPC client error carries in `data.httpStatus`, or null. Codes are the
 *  reliable channel — production replaces most backend error MESSAGES with a generic string. */
export function errorHttpStatus(e: unknown): number | null {
  if (typeof e !== 'object' || e === null) return null;
  const data = (e as Record<string, unknown>)['data'];
  if (typeof data !== 'object' || data === null) return null;
  const status = (data as Record<string, unknown>)['httpStatus'];
  return typeof status === 'number' ? status : null;
}

/**
 * Why a page could not be loaded, for `gate.fail(…)` and the "couldn't load" block. Only a reason the
 * user can act on: the server's refusal, or a lost connection. An unexpected fault has none.
 */
export function loadFailureReason(error: unknown): string | undefined {
  if (!isServerUnreachable(error)) {
    const code = getServerErrorCode(error);
    if (code === null || code === UNEXPECTED_SERVER_ERROR_CODE) return undefined;
  }
  return getUserErrorMessage(error, '') || undefined;
}
