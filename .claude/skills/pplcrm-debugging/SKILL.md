---
name: pplcrm-debugging
description: "Tracing a failed request through the backend error plumbing (AppError → tRPC → Pino) to the client toast, plus this stack's silent-failure traps. USE WHEN debugging a runtime failure, a useless 'Something went wrong' toast, a stuck spinner, a swallowed error, or when someone gives you a correlationId / support code. EXAMPLES: 'why did this fail in production but the toast is generic', 'user gave me a support code, find the log', 'the spinner never stops'."
---

# Debugging pplCRM

## The one thing that will waste your time if you don't know it

**There are two kinds of id, and they come from different places.**

1. **A request id** (since 2026-12-19). Every HTTP request gets one in
   `apps/backend/src/app/lib/request-id.ts` (`requestIdFor`, used as Fastify's `genReqId`): 12
   characters, `0-9A-F`, e.g. `3F2A9C1B7D4E`. An inbound `x-request-id` header is kept only when it
   matches `^[A-Za-z0-9_-]{8,64}$`; anything else is replaced. The same id is:
   - `reqId` on Fastify's `incoming request` / `request completed` lines,
   - `reqId` on the `'tRPC Error'` and `'tRPC Error Cause'` lines,
   - the `x-request-id` response header of every response, tRPC and REST,
   - `data.requestId` of a tRPC error sent to the client,
   - the `requestId` tag of the Sentry event for an unexpected 500.

   The user sees it only on an unexpected error (`INTERNAL_SERVER_ERROR`): the toast ends with
   **"Reference: 3F2A9C1B7D4E"** (`withSupportReference` in
   `apps/frontend/src/app/services/api/user-message.ts`). A validation, forbidden or not-found toast
   shows no reference, but its response still has the header and `data.requestId`, so ask for the
   failed call from the browser's network tab.

2. **A background-job "support code" or `[ref:…]`** (e.g. `A1B2C3D4`, 8 characters) → a job has no
   request. A job that is given up gets its own `correlationId`
   (`Math.random().toString(36).slice(2, 10).toUpperCase()`). For a mailbox sync the failure hooks
   in `apps/backend/src/app/jobs/handlers/sync.handlers.ts` make it and store
   `'The sync failed. Support code: ${correlationId}'` on the connection (`recordSyncError`); for
   any other job `apps/backend/src/app/lib/jobs/worker.ts` makes it and stores it as a `[ref:…]`
   prefix of `background_jobs.error`.

Grep the logs for the literal id in both cases (see below).

Since 2026-07-21, unexpected 500s (tRPC `INTERNAL_SERVER_ERROR`), unhandled Fastify route errors,
and every background-job/webhook failure are ALSO captured to **Sentry** when `SENTRY_DSN` is set
(prod) — with the full stack and a `trpcPath`/`jobType` tag, so check Sentry before grepping logs.
PII is scrubbed at the source (`apps/backend/src/instrument.ts`); see `pplcrm-observability`.

## The tRPC round trip (cite these when tracing)

A procedure throws → the client shows a toast. Every hop:

1. **Throw** — a procedure/repo throws an `AppError` subclass (`apps/backend/src/app/errors/app-errors.ts`:
   `NotFoundError`, `BadRequestError`, `ForbiddenError`, `ConflictError`, `InternalError`, …), a raw
   `Error`, or a `TRPCError`.
2. **Map** — `errorMappingMiddleware` (`apps/backend/src/trpc.ts`) wraps every `publicProcedure`
   and calls `toTRPCError(err)` (`apps/backend/src/app/errors/to-trpc-errors.ts`), which
   maps `AppError.status` → a tRPC code (400→`BAD_REQUEST`, 404→`NOT_FOUND`, etc.).
3. **The production-vs-dev message split** — `to-trpc-errors.ts` checks
   `const isDevOrTest = process.env['NODE_ENV'] !== 'production';`. In dev/test the underlying cause is
   appended to the message: `` `${err.message} (Cause: ${err.cause.message})` ``.
   **In production that append is skipped** — the client gets only the safe default message
   (e.g. `NotFoundError`'s `'Not found'`, `InternalError`'s `'Something went wrong, please try again'`).
   This is _the_ reason a prod toast is useless while the same bug is obvious locally. The real cause
   lives only in the server log.
4. **Log + format** — `errorFormatter` (`apps/backend/src/trpc.ts`) runs on every tRPC error and
   calls `logTrpcError`. A 5xx is logged as `logger.error({ err, path, reqId }, 'tRPC Error')` and,
   if there's a cause, `logger.error({ err: error.cause, path, reqId }, 'tRPC Error Cause')`. **The
   `'tRPC Error Cause'` line is the gold** — its serialized stack points at the file:line that
   actually threw. A 4xx (refused request) gets one `warn` line with `code`, `path`, `reqId` and
   `message` (plus `cause`, the message of the error the `AppError` wraps, when there is one), and no stack. The formatter then adds `requestId` to the `data` the client receives;
   for refused input it also adds `isZodError` and, when the schema rule that failed has a message
   written for people, `validationMessage` (`validationMessageFor` in
   `apps/backend/src/app/lib/validation-message.ts`; Zod's own texts are left out). (`errorFormatter` also collapses all sign-in failures to a
   generic message, so a bad-password toast is deliberately vague; that's not a bug.)
5. **Client receives** — `TRPCClientError` in the frontend link (`apps/frontend/src/app/services/api/trpc-service.ts`)
   is wrapped into `ApiError(msg, err)`, then `errorSvc.handle(finalErr)`. For an
   `INTERNAL_SERVER_ERROR`, `msg` is the server's message followed by `Reference: <requestId>`. For
   refused input it is `validationMessage`, or "Check the information you entered and try again."
   A request that got **no reply** (offline, outage) becomes a `NoReplyError` instead, with a fixed
   text from `noReplyMessage` in `user-message.ts`: "We can’t reach pplCRM. …" for a read, "We
   couldn’t confirm that this went through. …" for a write. The server logged nothing for it, and
   it never signs the user out.
   A page turns the error into text with `getUserErrorMessage(err, 'We couldn’t save the …')`, never with
   `err.message`: for an `INTERNAL_SERVER_ERROR` or a browser error that gives the page's own words (in
   development too, so read the real cause in the console), for a refusal the server's reason. The lint
   rule `local/no-raw-error-text` rejects a caught error's own text on screen (see `pplcrm-quality-gate`).
6. **Toast** — `ErrorService.handle` (`apps/frontend/src/app/services/error.service.ts`) passes the
   message to `HeldErrors` (`libs/uxcommon/src/components/alerts/held-errors.ts`), which holds it for
   `GENERAL_ERROR_HOLD_MS` (250 ms). If the page reports the same failure with its own text in that
   time, ONE toast appears: the page's text followed by the server's reason ("We couldn’t delete the
   file. Only admins can delete files."). A last sentence such as "Try again." is left out then. A reason is a message with any code except
   `INTERNAL_SERVER_ERROR`, or a REST 4xx answer; for an internal error only the reference is added.
   If the page reports nothing, the general message appears after the 250 ms. Sibling branches handle bare
   `TRPCClientError`s and non-tRPC originals. `UNAUTHORIZED` short-circuits into a redirect
   to `/signin` instead of a toast. So the toast text == the server's
   `shape.message` from step 3/4, plus the reference for an unexpected error.

REST routes (webhooks, file up/downloads) do **not** use this path — they hit the Fastify
`setErrorHandler` in `apps/backend/src/app/plugins/jsend-error-handler.plugin.ts`, which logs
unknown errors as `req.log.error({ err }, 'Unhandled error')` (the request's logger, so the line has
`reqId`) and returns a JSend envelope. The envelope has no id in its body; the id is in the
`x-request-id` response header.

## Grepping Pino output

Both loggers (`apps/backend/src/app/logger.ts` for the standalone `logger` that tRPC/workers use;
`apps/backend/src/fastify.server.ts` for the Fastify request logger) use `pino-pretty` **only
outside production** — log lines are human-pretty in local/dev runs, plain JSON in production (for
Log Analytics). Grep by the literal message label or the code string:

```bash
# A user's "Reference: 3F2A9C1B7D4E" (or an x-request-id header value): every line of that request
grep '3F2A9C1B7D4E'               # incoming request, tRPC Error, tRPC Error Cause, request completed
                                  # (production JSON: "reqId":"3F2A9C1B7D4E")

# A tRPC failure and its root cause (run against your captured server output / log file):
grep -A20 "tRPC Error Cause"      # the stack that actually threw — start here
grep "tRPC Error"                 # the mapped/sanitized error the client saw

# A user's background-sync "support code" (sync.handlers.ts logs correlationId + tenantId + campaignId):
grep -i "A1B2C3D4"                # matches the correlationId field in the log line
                                  # (the 'Support code' sentence itself goes to the DB token record, not the log)
grep "sync permanently failed"    # all MS/Google sync deaths (jobs/handlers/sync.handlers.ts)
grep "Job exceeded maximum attempts"   # any other job given up; the line has the [ref:…] code as correlationId

# REST/webhook path:
grep "Unhandled error"            # jsend-error-handler.plugin.ts
```

The `'tRPC Error'` lines go through the standalone `logger`, not Fastify's per-request logger, but
`logTrpcError` writes the same `reqId` on them, so one search by id finds both. A `'tRPC Error'`
line has no `reqId` only when the procedure was called without an HTTP request (a spec using
`createCaller`). Pinned by `apps/backend/src/app/lib/request-id.spec.ts`.

## Silent-failure traps specific to this codebase

1. **Aborted requests are toasted-swallowed by design.** `trpc-service.ts` guards the handler with
   `if (!isAbortError(err))` — an aborted in-flight request produces **no
   toast, no sign-out and no error surfaced**. `TRPCService.abort()` fires on component
   teardown and superseded loads. If a load "silently does nothing," confirm it wasn't aborted before
   hunting for a thrown error. Callers can also opt out entirely via `context.skipErrorHandler`; those calls go to
   `ErrorService.leaveToCaller`, so a spec that replaces `ErrorService` must provide that method too.

2. **A discarded loading-gate disposer = permanently stuck gate.** `createLoadingGate().begin()`
   (`libs/uxcommon/src/loading-gate.ts`) returns a disposer; the gate's `pendingCount` only
   decrements when you call it. The correct pattern is `using _ = this._loading.begin();`,
   e.g. in `person-view.ts`: the end of the block calls it. If you
   call `begin()` and **throw away the return value**, `visible` flips true after the 300ms delay and
   never resets. Real example of the discard shape:
   `apps/frontend/src/app/experiences/emails/ui/email-details/email-details.ts` —
   `this.noEmailMsgDelay.begin();`
   — there it's deliberate (a fallback message that should stay shown), but the identical code in a
   load path is a stuck-spinner bug. When a spinner never stops, grep the component for a `begin()`
   with neither `using` in front of it nor an `end()` in a `finally`.

3. **A floating promise on a fire-and-forget tRPC call swallows the failure.** ESLint's
   `no-floating-promises` forces every promise to be handled, and the common quick fix is a bare
   `.catch(() => console.error(...))` — which means the error is logged to the browser console but
   **never toasted**. Real example (same file as above):
   `this.store.loadEmailWithHeaders(e.id).catch((err) => console.error('Failed to load email header:', err))`.
   If data silently fails to appear with no toast, check the browser console for a swallowed
   `.catch` before assuming the request never fired.

4. **A preloaded chunk that failed to import poisons that route for the whole session.** `app.config.ts`
   uses `withPreloading(PreloadWhenSignedIn)` (`routing/preload-when-signed-in.ts`), so for a signed-in
   user every lazy route without `data: { skipPreload: true }` is `import()`ed in the background — and the
   strategy swallows preload failures (`catchError(() => EMPTY)`).
   Per the module spec a failed module URL stays failed in the document's module map, so the user's later
   click on that route fails **instantly, with no network request**, while the chunk is perfectly healthy on
   the server. On app.pplcrm.com (Cloudflare Pages, `/*  /index.html  200`) a momentarily missing chunk comes
   back as HTML, so the symptom reads `Failed to load module script: … MIME type of "text/html"` followed by
   `TypeError: Failed to fetch dynamically imported module: …/chunk-XXXX.js`. Don't go hunting the deploy —
   `curl -I` the chunk first; it usually 200s. `apps/frontend/src/app/routing/stale-bundle.ts` recognises
   all four engines' wording; `withNavigationErrorHandler` hard-loads the target URL once (a fresh document
   is the only cure), and `ErrorService` shows `STALE_BUNDLE_MESSAGE` when the one-per-30s claim is refused.

## Non-goals

- **TRPCError codes / how to throw them / transaction & outbox conventions** → `pplcrm-trpc-backend`.
  This skill is about _reading_ a failure after the fact, not authoring the endpoint.
- **Generic Node/Angular/browser debugging** (breakpoints, `--inspect`, DevTools) — out of scope; every
  tip here is about this repo's specific wiring.
- **Reproducing/driving a change to confirm a fix** → use the `/verify` and `/run` slash-command skills.
