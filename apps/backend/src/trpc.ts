// tsco:ignore
//
import * as Sentry from '@sentry/node';
import { TRPCError, initTRPC } from '@trpc/server';
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import { ZodError } from 'zod';
import type { FastifyRequest } from 'fastify';
import type { Context } from './context';
import { isAppErrorLike, toTRPCError } from './app/errors/to-trpc-errors';
import { isSafeRequestId } from './app/lib/request-id';
import { validationMessageFor } from './app/lib/validation-message';
import superjson from 'superjson';
import { logger } from './app/logger';
import { GENERIC_SIGNIN_ERROR, isPrivilegedRole } from '../../../libs/common/src';

// Shown to the client in place of any unexpected (500) error's real message in production.
const GENERIC_INTERNAL_ERROR = 'Something went wrong, please try again';

const HTTP_SERVER_ERROR = 500;

/**
 * Server errors (5xx) are logged at error with both stacks. A refused request (4xx: not signed in,
 * not allowed, invalid input, not found) is expected, so it gets one warn line without a stack.
 * Sentry does not read these lines; the formatter below reports to it separately.
 */
function logTrpcError(error: TRPCError, path: string, requestId: string | undefined): void {
  // Named `reqId` like Fastify's own request lines, so one search finds every line of a request.
  const request = requestId === undefined ? {} : { reqId: requestId };
  if (getHTTPStatusCodeFromError(error) >= HTTP_SERVER_ERROR) {
    logger.error({ err: error, path, ...request }, 'tRPC Error');
    if (error.cause) {
      logger.error({ err: error.cause, path, ...request }, 'tRPC Error Cause');
    }
    return;
  }
  // error.cause is usually the AppError with the same message; what that one wraps is the new part.
  const rootCause = error.cause?.cause;
  logger.warn(
    {
      code: error.code,
      path,
      ...request,
      message: error.message,
      ...(rootCause instanceof Error ? { cause: rootCause.message } : {}),
    },
    'tRPC Error',
  );
}

/**
 * The id of the HTTP request that a failed procedure belongs to (Fastify's `req.id`, see
 * request-id.ts). Undefined when the context has no request, as in specs that call a procedure
 * directly, and for an id that is not in the safe pattern.
 */
function requestIdOf(ctx: Context | undefined): string | undefined {
  const req: FastifyRequest | undefined = ctx?.req;
  return isSafeRequestId(req?.id) ? req.id : undefined;
}

/**
 * Adds the request id to the error data that the client receives, so a user can quote it and it can
 * be matched to the `reqId` of the log lines. Nothing else about the request is added.
 */
function withRequestId<S extends { data: object }>(shape: S, requestId: string | undefined): S {
  if (requestId === undefined) return shape;
  return { ...shape, data: { ...shape.data, requestId } };
}

const trpc = initTRPC.context<Context>().create({
  transformer: superjson,
  errorFormatter({ shape, error, ctx }) {
    const requestId = requestIdOf(ctx);
    // Path may be on error.path, or on shape.data.path (or absent)
    const errorObj = error as unknown as Record<string, unknown>;
    const pathStr: string =
      (typeof errorObj['path'] === 'string' ? errorObj['path'] : undefined) ??
      (shape.data?.path as string | undefined) ??
      '';

    logTrpcError(error, pathStr, requestId);

    // In production, never let an unexpected error's raw message reach the client. AppErrors are
    // mapped to explicit non-500 codes by the errorMappingMiddleware; anything still surfacing as
    // INTERNAL_SERVER_ERROR is unexpected (a raw Kysely/Postgres error, a TypeError, etc.) and its
    // message can leak internals (e.g. a constraint/table/column name), so redact it here. tRPC v11
    // resolves a downstream throw to a result rather than rejecting, so the middleware can miss
    // non-AppError causes — this formatter is the last line that always runs. Dev/test keep the
    // real message for debuggability.
    if (process.env['NODE_ENV'] === 'production' && error.code === 'INTERNAL_SERVER_ERROR') {
      shape = { ...shape, message: GENERIC_INTERNAL_ERROR };
    }
    // Only unexpected 500s go to Sentry — AppErrors are mapped to non-500 codes by
    // errorMappingMiddleware before this runs, so expected domain failures stay out.
    // No-op when SENTRY_DSN is unset (see instrument.ts).
    if (error.code === 'INTERNAL_SERVER_ERROR') {
      Sentry.captureException(error.cause ?? error, {
        tags: { trpcPath: pathStr, ...(requestId === undefined ? {} : { requestId }) },
      });
    }

    const isSignIn = pathStr === 'signIn' || pathStr.endsWith('.signIn') || pathStr === 'auth.signIn';

    // Zod/input → BAD_REQUEST in tRPC v10; zodError is also surfaced on shape.data
    const isZod =
      error.cause instanceof ZodError || Boolean((shape.data as Record<string, unknown> | undefined)?.['zodError']);

    const isZodOrBadRequest = isZod || error.code === 'BAD_REQUEST';

    // Collapse auth-ish cases
    const isCredsProblem =
      error.code === 'UNAUTHORIZED' ||
      error.code === 'NOT_FOUND' ||
      error.cause?.name === 'InvalidCredentialsError' ||
      (error.cause as unknown as Record<string, unknown> | undefined)?.['code'] === 'USER_NOT_FOUND';

    let finalShape = shape;
    if (isZod) {
      // Input only: a result that fails its own schema (a 500) is no mistake of the person's.
      const validationMessage =
        error.code === 'BAD_REQUEST' && !isSignIn && error.cause instanceof ZodError
          ? validationMessageFor(error.cause)
          : undefined;
      finalShape = {
        ...shape,
        data: {
          ...shape.data,
          code: 'BAD_REQUEST',
          isZodError: true,
          ...(validationMessage === undefined ? {} : { validationMessage }),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tRPC v11 does not export shape.data's type; see pplcrm-any-exceptions
        } as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tRPC v11 does not export the error-shape type; see pplcrm-any-exceptions
      } as any;
    }

    if (isSignIn && (isZodOrBadRequest || isCredsProblem)) {
      return withRequestId({ ...finalShape, message: GENERIC_SIGNIN_ERROR }, requestId);
    }

    // Forward safe metadata from AppError (e.g. retryAfterSec for rate limits)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tRPC v11 does not export error.cause's type; see pplcrm-any-exceptions
    const causeData = (error.cause as any)?.data;
    if (causeData && typeof causeData === 'object' && !Array.isArray(causeData)) {
      // The id is added last, so data on the cause cannot replace it.
      return withRequestId({ ...finalShape, data: { ...finalShape.data, ...causeData } }, requestId);
    }

    return withRequestId(finalShape, requestId);
  },
});

export const middleware = trpc.middleware;

const errorMappingMiddleware = middleware(async (opts) => {
  // tRPC v11 middleware: a downstream throw does NOT reject `next()` — it resolves to a
  // `{ ok: false, error }` result whose `error` is already a TRPCError (default code
  // INTERNAL_SERVER_ERROR) wrapping the original throw as `.cause`. So we can't rely on
  // try/catch here; we inspect the result and remap AppErrors from the cause, preserving
  // their intended status (e.g. UnauthorizedError -> 401, not a generic 500). The try/catch
  // is kept as a safety net in case a future path throws synchronously.
  let result: Awaited<ReturnType<typeof opts.next>>;
  try {
    result = await opts.next();
  } catch (err) {
    throw toTRPCError(err);
  }

  if (!result.ok && isAppErrorLike(result.error.cause)) {
    throw toTRPCError(result.error.cause);
  }

  return result;
});

/**
 * Largest input of a query sent as POST. Node refuses a request whose URL and headers pass 16 KiB,
 * which is what limits a query sent as GET. Many query inputs have lists with no length limit of
 * their own (filters, columns), so without this a POST would raise that limit to the 1 MiB body limit.
 */
const MAX_POSTED_QUERY_BYTES = 16 * 1024;

const limitPostedQueryInput = middleware(async (opts) => {
  // Specs call procedures with a context that has no request.
  const req: FastifyRequest | undefined = opts.ctx.req;
  if (opts.type !== 'query' || req?.method !== 'POST') return opts.next();

  // The tRPC plugin leaves a JSON body as text. Any other kind (a form, a binary stream) has no
  // size known here, and no query needs one. No body at all is a query without input.
  const body = req.body;
  if (body == null) return opts.next();
  if (typeof body !== 'string') {
    throw new TRPCError({ code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Send the input of a query as JSON.' });
  }
  if (Buffer.byteLength(body) > MAX_POSTED_QUERY_BYTES) {
    throw new TRPCError({
      code: 'PAYLOAD_TOO_LARGE',
      message: 'This request is too large. Use fewer filters and try again.',
    });
  }
  return opts.next();
});

/**
 * Sign-in, sign-up and emailed codes have to find out which workspace the caller belongs to, so these
 * procedures may read across workspaces. `isAuthed` narrows every signed-in call to its own one.
 */
const acrossTenants = middleware((opts) => runAcrossTenants(() => opts.next()));

export const publicProcedure = trpc.procedure.use(limitPostedQueryInput).use(errorMappingMiddleware).use(acrossTenants);

export const router = trpc.router;

import { BaseRepository } from './app/lib/base.repo';
import { resolveCampaignPin } from './app/lib/campaign-pin';
import { assertWithinRateLimit, isRateLimited } from './app/lib/rate-limiter';
import { runAcrossTenants, runWithTenant } from './app/lib/tenant-context';
import { hashToken } from './app/lib/token-hash';

/**
 * Campaigns §15 — input keys that name a campaign context. Editors/Viewers are
 * pinned to their admin-assigned campaign, so any of these keys arriving with a
 * different id is a scope violation (the UI never sends one; only a tampered
 * client would). Admin-only inputs (carry-over's source/target ids) are gated by
 * adminOrOwnerProcedure and deliberately not listed here.
 */
const CAMPAIGN_INPUT_KEYS = new Set(['campaignId', 'campaign_id']);

/** Sentinel added when a campaign key holds a shape we cannot compare — see below. */
const UNCOMPARABLE_CAMPAIGN_ID = '\u0000uncomparable';

/**
 * Collect every campaign id named by the (already-deserialized) raw input, at any depth.
 *
 * This runs on `getRawInput()`, i.e. BEFORE Zod validation, so it must not assume the
 * value has the shape the schema will eventually demand. Anything under a campaign key
 * that is not a plain scalar — an array, an object, a boolean — is recorded as
 * {@link UNCOMPARABLE_CAMPAIGN_ID} so the caller denies rather than skipping it.
 *
 * Only key names count, never the text of a value: a list rule may name a tag "Campaign
 * volunteer". It works through a list instead of calling itself, so deep input cannot exhaust the
 * stack, and it visits each object once, because superjson can deserialize an object that contains itself.
 */
function collectCampaignIds(input: unknown): Set<string> {
  const ids = new Set<string>();
  const seen = new Set<object>();
  const pending: unknown[] = [input];
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === null || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    const entries: [string, unknown][] = Object.entries(value);
    for (const [key, v] of entries) {
      if (Array.isArray(value) || !CAMPAIGN_INPUT_KEYS.has(key)) {
        pending.push(v);
      } else if (typeof v === 'string') {
        // An empty string is "unset", which is a legitimate way to mean "no filter".
        if (v !== '') ids.add(v);
      } else if (typeof v === 'number') {
        ids.add(String(v));
      } else if (v !== undefined && v !== null) {
        ids.add(UNCOMPARABLE_CAMPAIGN_ID);
      }
    }
  }
  return ids;
}

/**
 * Mutations a `viewer` may still call. Everything here is the viewer acting on their own account
 * rather than on workspace data: undoing an email change they did not request, signing out,
 * ending their own sessions on other devices, their passkeys, photo and tour progress, their own
 * notifications, and choosing whose remote images load in their own inbox. Someone who lost a phone
 * must be able to revoke it whatever their role — the read-only restriction is about the workspace's
 * records, not about their own access to it. Reporting a bug writes to pplCRM, not to those records.
 *
 * A bare name matches in every router, so add one only if each procedure with that name is about the
 * caller's own account; otherwise write it with its router. The permission matrix spec lists the
 * procedures these names open.
 */
const VIEWER_ALLOWED_MUTATIONS = [
  'cancelEmailChange',
  'signOut',
  'revokeSession',
  'revokeOtherSessions',
  'dismissPasskeyPrompt',
  'passkeyRegistrationOptions',
  'reauthPasskeyOptions',
  'verifyPasskeyRegistration',
  'updatePasskeyName',
  'deletePasskey',
  'uploadAvatar',
  'deleteAvatar',
  'setTourState',
  'markRead',
  'markAllRead',
  // The notification switches. ProfileService.updateUser refuses a Viewer every other field.
  'updateUserProfile',
  'setAlwaysShowImages',
  // Inbox read/unread is stored per user (email_read_states), and opening an unread email marks it.
  'setEmailReadStatus',
  'bugReports.report',
];

/**
 * Calls one signed-in user may make per minute, over all their tabs. Far above what the pages send
 * (a page load is some tens of calls); it stops a script or a page stuck in a loop from taking the
 * database connections of every workspace (PLAT-4).
 */
const MAX_CALLS_PER_USER = 900;
const CALL_WINDOW_MS = 60_000;

const isAuthed = middleware(async (opts) => {
  const { ctx } = opts;

  if (!ctx.auth?.user_id || !ctx.auth?.tenant_id || !ctx.auth?.session_id) {
    throw new TRPCError({ code: 'UNAUTHORIZED' });
  }
  // Capture the narrowed, non-null auth so the closure below keeps the narrowing.
  const auth = ctx.auth;

  // Before any query. A refused call is not counted, so a page that keeps retrying recovers.
  const rateKey = `user:${auth.user_id}:calls`;
  try {
    assertWithinRateLimit(rateKey, MAX_CALLS_PER_USER, CALL_WINDOW_MS);
  } catch (err) {
    throw toTRPCError(err);
  }
  isRateLimited(rateKey, MAX_CALLS_PER_USER, CALL_WINDOW_MS);

  // S-1 (schema review 2026-07-06 §6): bind the tenant to the async context for
  // the remainder of the request. The runtime pool's onReserveConnection hook
  // (base.repo.ts) reads it and sets the `app.tenant_id` GUC on every connection
  // checkout, so Postgres RLS scopes every query — a backstop beneath the
  // app-level `.where('tenant_id', …)` filters. Wrapping the auth lookups too is
  // harmless (they are already tenant-scoped) and covers all downstream resolvers.
  return runWithTenant(auth.tenant_id, async () => {
    let user: { role: string | null; verified: boolean; campaign_id: string | null } | undefined;
    if (/^\d+$/.test(auth.user_id)) {
      const record = await BaseRepository.dbInstance
        .selectFrom('authusers')
        .select(['role', 'verified', 'campaign_id'])
        .where('id', '=', auth.user_id)
        .where('tenant_id', '=', auth.tenant_id)
        .executeTakeFirst();
      if (record) {
        user = {
          role: record.role,
          verified: record.verified === true || String(record.verified) === 'true',
          campaign_id: record.campaign_id != null ? String(record.campaign_id) : null,
        };
      }
    }

    if (!user) {
      throw new TRPCError({ code: 'UNAUTHORIZED' });
    }

    // Enforce session revocation. The access token embeds the plaintext session_id;
    // its hash must still map to an active, unexpired row in `sessions`. Deleting the
    // session (sign-out, tenant pause/deletion, password reset, email-change confirm)
    // therefore invalidates the access token immediately instead of leaving it usable
    // until the ~30-minute JWT expiry.
    const session = await BaseRepository.dbInstance
      .selectFrom('sessions')
      .select(['id', 'expires_at'])
      .where('session_id', '=', hashToken(auth.session_id))
      .where('user_id', '=', auth.user_id)
      .where('tenant_id', '=', auth.tenant_id)
      .where('status', '=', 'active')
      .executeTakeFirst();

    if (!session) {
      throw new TRPCError({ code: 'UNAUTHORIZED' });
    }
    if (session.expires_at && new Date(session.expires_at).getTime() < Date.now()) {
      throw new TRPCError({ code: 'UNAUTHORIZED' });
    }

    if (opts.type === 'mutation' && user.role === 'viewer') {
      const isExempt = VIEWER_ALLOWED_MUTATIONS.some((name) => opts.path === name || opts.path.endsWith(`.${name}`));
      if (!isExempt) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Viewers are not allowed to make changes.',
        });
      }
    }

    // Campaigns §15 — everyone who is not an admin/owner belongs to exactly one
    // campaign (their admin-assigned one, or the office when unassigned).
    //
    // This resolves the pin for ALL such callers, not just those who happened to
    // send a campaign key. The pin is then bound to the async context below, so
    // repositories scope by it even when the request names no campaign at all —
    // previously, omitting `campaignId` disabled scoping and returned every
    // campaign's rows. A campaign key that disagrees with the pin is still a
    // cross-campaign attempt and is refused here.
    let pinnedCampaign: string | null = null;
    if (!isPrivilegedRole(user.role)) {
      pinnedCampaign = await resolveCampaignPin(BaseRepository.dbInstance, {
        tenant_id: auth.tenant_id,
        role: user.role,
        campaign_id: user.campaign_id,
      });

      for (const id of collectCampaignIds(await opts.getRawInput())) {
        if (id !== pinnedCampaign) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            // The app reads the assignment when it opens, so it has to be loaded again to follow a change.
            message:
              'You can only work in your assigned campaign. If an Admin has changed your campaign, reload the page.',
          });
        }
      }
    }

    const authWithRole = {
      ...auth,
      role: user.role,
      campaign_id: pinnedCampaign,
    };

    // Re-enter the async context carrying the campaign pin, so every query issued
    // downstream is campaign-scoped without each call site having to remember.
    return runWithTenant(auth.tenant_id, () => opts.next({ ctx: { ...ctx, auth: authWithRole } }), pinnedCampaign);
  });
});

export const authProcedure = publicProcedure.use(isAuthed);

/**
 * For actions only the workspace owner may take. `message` is what everyone else is told. The role
 * is the one `isAuthed` read from the database for this request, never a claim in the token.
 */
export const ownerProcedure = (message: string) =>
  authProcedure.use(async function requireOwner(opts) {
    if (opts.ctx.auth.role !== 'owner') throw new TRPCError({ code: 'FORBIDDEN', message });
    return opts.next({ ctx: opts.ctx });
  });

export const adminOrOwnerProcedure = authProcedure.use(async (opts) => {
  const { ctx } = opts;
  if (ctx.auth.role !== 'admin' && ctx.auth.role !== 'owner') {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Only admins or owners can perform this action.',
    });
  }
  return opts.next({ ctx });
});
