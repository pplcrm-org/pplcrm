/**
 * Removing private link codes from text that leaves the request: the request log and the error
 * reports sent to Sentry. Whoever holds one of these links can use it, so the code in it is a
 * credential.
 *
 * Matching the path text, not the matched route, also covers requests that reach no token route (a
 * CORS preflight, a HEAD request, an address with something added to it).
 *
 * This file must not import `env` or anything that does: `instrument.ts` loads it before all else.
 */

export const REDACTED = '[redacted]';

/**
 * API routes whose next path segment is a link code. A new `/:token` route must be added here;
 * fastify.server.request-logging.spec.ts fails until it is.
 */
const API_LINK = 'api\\/(?:canvass\\/t|companion\\/(?:approve|organizer)|donor-portal|unsubscribe|tenant-approval)';

/**
 * Pages whose next path segment is a link code: volunteer assignment (/t), retired delivery route
 * (/r), QR join (/j), approve-by-text (/a), organizer (/o) and donor page (/g).
 */
const PAGE_LINK = '[trjaog]';

/**
 * A link code in a path, with plain or percent-encoded slashes. A route template (`/t/:token`) and
 * the donor portal's fixed `/request-link` address hold no code and stay readable.
 */
const TOKEN_IN_PATH = new RegExp(
  `((?:\\/|%2F)(?:${API_LINK}|${PAGE_LINK})(?:\\/|%2F))(?!:|request-link(?![\\w-]))[^\\/\\s?#&%"'<>()\\[\\]{},;]+`,
  'gi',
);

/** Query parameters that carry a credential: link codes, signed downloads, OAuth answers, storage signatures. */
const SECRET_PARAMETER =
  /([?&](?:amp;)?(?:token|code|st|state|sig|signature|key|access_token|refresh_token|id_token)=)[^&\s#"'<>]+/gi;

/** A query string inside a longer text, for a value that is a whole URL. */
const URL_QUERY = /^([^\s?]+)\?\S*$/;

/** A code quoted on its own: 64 hex digits (`generateToken`), a UUID-free signed token (three dotted parts). */
const BARE_CODE = /\b[0-9a-f]{64}\b|\beyJ[\w-]+\.[\w-]+\.[\w-]+/gi;

const SECRET_FIELD = /token|secret|password|passwd|authorization|cookie|api[-_]?key/i;
const QUERY_FIELD = /^(?:(?:http|url)\.)?(?:query|query_string|querystring)$/i;
const MAX_DEPTH = 8;

/** The path with any link code replaced. */
export function redactTokenPaths(text: string): string {
  return text.replace(TOKEN_IN_PATH, `$1${REDACTED}`);
}

/** Free text with every link code replaced, whether it stands in a path, in a query string or alone. */
export function redactLinkTokens(text: string): string {
  return redactTokenPaths(text).replace(SECRET_PARAMETER, `$1${REDACTED}`).replace(BARE_CODE, REDACTED);
}

/** A copy of `value` with link codes removed from every string in it, and secret-named fields blanked. */
function redactDeep(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return redactLinkTokens(value.replace(URL_QUERY, '$1'));
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, depth + 1));
  if (value instanceof Date) return value;
  if (value instanceof Error) return redactLinkTokens(`${value.name}: ${value.message}`);
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      redactLinkTokens(key),
      item != null && (SECRET_FIELD.test(key) || QUERY_FIELD.test(key)) ? REDACTED : redactDeep(item, depth + 1),
    ]),
  );
}

/** The parts of a Sentry event that can hold text from a request. Stack frames hold file names only. */
interface ReportedEvent {
  message?: unknown;
  logentry?: unknown;
  transaction?: unknown;
  fingerprint?: unknown;
  request?: unknown;
  breadcrumbs?: unknown;
  tags?: unknown;
  extra?: unknown;
  contexts?: unknown;
  exception?: { values?: { value?: string; mechanism?: unknown }[] };
}

const EVENT_FIELDS = [
  'message',
  'logentry',
  'transaction',
  'fingerprint',
  'request',
  'breadcrumbs',
  'tags',
  'extra',
  'contexts',
] as const;

/** Remove link codes from a Sentry event, in place. The query string of a URL is dropped whole. */
export function scrubEventLinkTokens(event: ReportedEvent): void {
  for (const field of EVENT_FIELDS) {
    if (event[field] !== undefined) event[field] = redactDeep(event[field]);
  }
  for (const exception of event.exception?.values ?? []) {
    if (exception.value !== undefined) exception.value = redactLinkTokens(exception.value);
    if (exception.mechanism !== undefined) exception.mechanism = redactDeep(exception.mechanism);
  }
}
