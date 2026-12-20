import { isAppErrorLike } from '../errors/to-trpc-errors';

/**
 * Error → client-message allowlist for the public, unauthenticated REST routes
 * (canvass companion, deliveries volunteer page, companion access gate).
 *
 * Only the app's own error family (AppError subclasses — recognised structurally
 * via {@link isAppErrorLike}, so duplicate ESM module instances under the dev
 * server can't defeat the check) carries deliberate, client-safe messages.
 * Anything else — a Kysely/Postgres error naming constraints or columns, a
 * TypeError — gets the caller-supplied fallback so internals never reach an
 * unauthenticated caller. This mirrors what `toTRPCError` already does for the
 * authenticated tRPC surface. Callers keep logging the full error server-side.
 */
export function publicMessageOf(err: unknown, fallback: string): string {
  if (isAppErrorLike(err) && err.message) return err.message;
  return fallback;
}

/** What a visitor reads when the failure was on our side. The route logs the real error. */
export const PUBLIC_FAILURE_MESSAGE = 'Something went wrong on our side. Please try again.';

/** The HTTP status an error asks for; 500 when it names none, which is the case for a database error. */
export function httpStatusOf(err: unknown): number {
  if (typeof err !== 'object' || err === null) return 500;
  const { status, statusCode } = err as { status?: unknown; statusCode?: unknown };
  const candidate = statusCode ?? status;
  return typeof candidate === 'number' && candidate >= 400 && candidate <= 599 ? candidate : 500;
}

/**
 * True when the server refused the link (a 4xx), false when it could not find out (a database or
 * other internal failure). Only the first may be shown as "this link isn't active": a 429 is a
 * request to wait, so it counts as neither refused nor broken and is not a dead link.
 */
export function isLinkRefusal(err: unknown): boolean {
  const status = httpStatusOf(err);
  return status < 500 && status !== 429;
}

/**
 * TRPC error codes whose messages are written for the end user. Anything outside this
 * set (INTERNAL_SERVER_ERROR above all) is not client copy and must not be echoed.
 */
const CLIENT_SAFE_TRPC_CODES: ReadonlySet<string> = new Set([
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'PRECONDITION_FAILED',
  'PAYLOAD_TOO_LARGE',
  'UNPROCESSABLE_CONTENT',
  'TOO_MANY_REQUESTS',
]);

/** Structural TRPCError check — instanceof can be defeated by duplicate ESM module instances. */
function isClientSafeTRPCErrorLike(err: unknown): err is Error {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && CLIENT_SAFE_TRPC_CODES.has(code);
}

/**
 * Like {@link publicMessageOf}, for the public routes whose controllers throw client-facing
 * copy as TRPCError (events RSVP, web-form submission, volunteer signup). Passes through
 * messages from the app's own error family and from TRPCErrors with a client-facing code;
 * a framework or driver error that merely carries a sub-500 `statusCode` gets the fallback.
 */
export function publicClientMessageOf(err: unknown, fallback: string): string {
  if (isAppErrorLike(err) && err.message) return err.message;
  if (isClientSafeTRPCErrorLike(err) && err.message) return err.message;
  return fallback;
}

/**
 * What to tell a visitor whose submission failed. A 4xx means it was refused, so nothing was saved;
 * anything else may have failed after the save, so the visitor is told that the result is unknown.
 */
export function submissionErrorMessageOf(
  err: unknown,
  status: number,
  copy: { refused: string; unconfirmed: string },
): string {
  return status >= 400 && status < 500 ? publicClientMessageOf(err, copy.refused) : copy.unconfirmed;
}
