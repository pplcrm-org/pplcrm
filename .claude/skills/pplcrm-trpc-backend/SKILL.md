---
name: pplcrm-trpc-backend
description: "Building tRPC backend endpoints: procedure/router/controller/repo layering, throwing AppError subclasses (not raw TRPCError), the error-sanitization boundary, Kysely transactions via repo.transaction(), and the background_jobs transactional-outbox pattern. USE WHEN adding or changing a backend endpoint, wiring a tRPC procedure, deciding which error to throw, wrapping a multi-table write in a transaction, or enqueuing background work. EXAMPLES: 'this mutation needs to update two tables atomically', 'which error code for a duplicate name', 'send an email from a mutation without a ghost job'."
---

# tRPC Backend Endpoints (pplCRM)

## The layering — 4 files, not 1

A backend feature is split across a module folder `apps/backend/src/app/modules/<name>/` (see `teams/`):

- `trpc.router.ts` — thin. Declares procedures, attaches Zod input, delegates to the controller. No business logic.
- `controller.ts` — business logic, validation, transactions. Extends `BaseController`.
- `repositories/*.repo.ts` — Kysely queries. Extends `BaseRepository`.

Routers are composed into the **root tRPC router** in `apps/backend/src/app/modules/trpc.ts` (`export const trpcRouter = router({ ... teams: TeamsRouter ... })`). Do **not** register tRPC routers in `apps/backend/src/app/routes.ts` — that file is only for public REST/webhook routes (Stripe, OAuth callbacks, file downloads).

### Router skeleton (abridged from the real `teams/trpc.router.ts` — read that file for the full version)

```ts
import { z } from 'zod';

import { AddTeamObj, UpdateTeamObj, idSchema } from '../../../../../../libs/common/src';
import { authProcedure, router } from '../../../trpc';
import { TeamsController } from './controller';

const controller = new TeamsController();

function add() {
  return authProcedure.input(AddTeamObj).mutation(({ ctx, input }) => controller.addTeam(ctx.auth, input));
}
function update() {
  return authProcedure
    .input(z.object({ id: idSchema, data: UpdateTeamObj }))
    .mutation(({ ctx, input }) => controller.updateTeam(ctx.auth, input.id, input.data));
}

export const TeamsRouter = router({ add: add(), update: update() /* getAll, getById, delete ... */ });
```

- **Pick the right procedure builder** (all from `apps/backend/src/trpc.ts`): `publicProcedure` (no auth), `authProcedure` (requires `ctx.auth`; also blocks `viewer` role from mutations), `adminOrOwnerProcedure` (admin/owner only), `ownerProcedure('<what everyone else is told>')` (owner only). Almost everything uses `authProcedure`.
- **A plan-gated module wraps the builder once** at the top of its router, as the real `teams/trpc.router.ts` does: `const authProcedure = baseAuthProcedure.use(planFeatureGate('volunteers'));` (`lib/plan-gate.ts`). The gate blocks mutations and lets queries through. See `pplcrm-sending-guards`.
- Every procedure refuses a **query sent as POST** whose body is over 16 KiB (`PAYLOAD_TOO_LARGE`, `limitPostedQueryInput` in `trpc.ts`), the same size a query sent as GET may have.
- `ctx.auth` (`IAuthKeyPayload`) carries `tenant_id`, `user_id`, `role`. Pass it into the controller; every query must be scoped by `tenant_id` — that is `pplcrm-tenant-safety`'s territory, not repeated here.
- `.query()` for reads, `.mutation()` for writes. `.input(...)` takes a Zod schema — schema conventions (the `AddXObj`/`UpdateXObj` triad from `@common`) belong to `pplcrm-schemas-validation`; here just know the parsed, typed value arrives as `input`.

## Errors: throw AppError subclasses, not raw TRPCError

Every procedure is wrapped by `errorMappingMiddleware` (`trpc.ts`), which catches whatever you throw and runs it through `toTRPCError` (`apps/backend/src/app/errors/to-trpc-errors.ts`). So in controllers/services, throw the semantic classes from `apps/backend/src/app/errors/app-errors.ts` — they carry the HTTP status that maps to the tRPC code:

| Throw (app-errors.ts)                    | HTTP | tRPC code (to-trpc-errors.ts) |
| ---------------------------------------- | ---- | ----------------------------- |
| `BadRequestError`                        | 400  | `BAD_REQUEST`                 |
| `UnauthorizedError`                      | 401  | `UNAUTHORIZED`                |
| `ForbiddenError`                         | 403  | `FORBIDDEN`                   |
| `NotFoundError`                          | 404  | `NOT_FOUND`                   |
| `ConflictError`                          | 409  | `CONFLICT`                    |
| `PreconditionFailedError`                | 412  | `PRECONDITION_FAILED`         |
| `TooManyRequestsError`                   | 429  | `TOO_MANY_REQUESTS`           |
| `InternalError` / `ServerMisconfigError` | 500  | `INTERNAL_SERVER_ERROR`       |

By actual usage, the codes thrown across `modules/**` are dominated by `BAD_REQUEST`, `NOT_FOUND`, and `INTERNAL_SERVER_ERROR`, then `TOO_MANY_REQUESTS`, `FORBIDDEN`, `CONFLICT`, `UNAUTHORIZED` (grep `code: '...'` over `modules/`).

### `UNAUTHORIZED` vs `FORBIDDEN` — do not mix these up (client contract)

This distinction is load-bearing, not stylistic. The frontend treats **`UNAUTHORIZED` as "the session is dead"** and force-signs-the-user-out (`errorLink` in `apps/frontend/src/app/services/api/trpc-service.ts` calls `ErrorService.redirectToSignIn()` on any `UNAUTHORIZED`, even when the caller passed `skipErrorHandler`). So:

- **`UNAUTHORIZED` / `UnauthorizedError` (401) = _not authenticated_ only** — missing/invalid/expired token, revoked or expired session, bad sign-in credentials, failed passkey/2FA challenge, email-not-verified during auth. The auth+session middleware in `trpc.ts` (`isAuthed`) is the canonical producer.
- **`FORBIDDEN` / `ForbiddenError` (403) = _authenticated but not allowed_** — every role/permission/ownership check. "Viewers can't make changes", "only admins or owners", "admins can't demote an owner", "you don't have permission to …". The `adminOrOwnerProcedure` and the viewer-mutation gate in `trpc.ts` are the models.

**Throwing `UNAUTHORIZED` for a permission failure will log the user out instead of showing "you don't have permission".** If you're denying an action based on _who the user is_ (role, ownership, plan), it is always `FORBIDDEN`. Reserve `UNAUTHORIZED` for _whether the user is signed in at all_.

Real example, `teams/controller.ts` (`addTeam`):

```ts
if (volunteers.length !== volunteerIds.length) {
  throw new BadRequestError('We couldn’t find everyone you chose. Someone may have been deleted or merged.');
}
...
if (!created) throw new NotFoundError('We couldn’t create the team. Try again.');
```

Raw `new TRPCError({ code, message })` belongs to the tRPC layer: the auth/permission middleware in `src/trpc.ts`, `toTRPCError`, and shared code in `lib/`. In `modules/**` and `jobs/**` throw the `AppError` subclass — it keeps controllers transport-agnostic and testable. Some controllers still have older raw ones (e.g. `settings/controller.ts`); a lint rule stops new ones, see "Raw `TRPCError`" below. `toTRPCError` passes an already-thrown `TRPCError` through untouched.

### The sanitization boundary (what actually happens)

`toTRPCError` is the leak guard. For an **unknown/unexpected** throw it returns the fixed message `'Something went wrong, please try again'` with `INTERNAL_SERVER_ERROR` and never exposes the raw error. Only when `NODE_ENV !== 'production'` does it append `(Cause: ...)`. Separately, the tRPC `errorFormatter` logs the full error and its cause server-side via **Pino** (`apps/backend/src/app/logger.ts`) before the sanitized shape goes out.

**The request id (added 2026-12-19).** Every HTTP request has one id, Fastify's `req.id`, made by `requestIdFor` in `apps/backend/src/app/lib/request-id.ts` (12 characters, `0-9A-F`; an inbound `x-request-id` is kept only when it matches `^[A-Za-z0-9_-]{8,64}$`). The `errorFormatter` reads it from `ctx.req.id` and does two things with it: logs it as `reqId` on the `'tRPC Error'` / `'tRPC Error Cause'` lines, and adds it to the client error as `data.requestId`. Every response also has it in the `x-request-id` header. You do not write any code for this in a procedure. The client error shape is therefore:

```ts
{ message, code, data: { code, httpStatus, path, requestId, ...AppError.data } } // + isZodError and validationMessage for input errors
```

`requestId` is absent only when the context has no request (specs that call a procedure through `createCaller`). It is the **only** field the formatter adds for tracing — do not add the cause, the stack or a query to `data`. The frontend shows it as "Reference: <id>" on `INTERNAL_SERVER_ERROR` toasts only (`withSupportReference` in `apps/frontend/src/app/services/api/user-message.ts`).

**Background jobs have no request**, so a job that is given up gets its own `correlationId` (8 characters). Real example, `msSyncFailureHook` in `jobs/handlers/sync.handlers.ts`:

```ts
const correlationId = newSupportCode(); // Math.random().toString(36).slice(2, 10).toUpperCase()
logger.error({ err, cause, correlationId, tenantId, campaignId }, 'MS sync permanently failed');
await msOAuthService(db).recordSyncError(tenantId, campaignId, `The sync failed. Support code: ${correlationId}`);
```

For any other job type, `lib/jobs/worker.ts` makes the code itself and stores it as a `[ref:…]` prefix of `background_jobs.error`.

That is the pattern to copy if a job needs a user-facing support code: log the full error + code with Pino, surface only the code. Inside a request, use the request id above instead of making a second code.

## Insert/Update payload types: use `OperationDataType`, not hand-rolled interfaces

The repo doesn't take Kysely's `Insertable`/`Updateable` directly — it wraps them as `OperationDataType<T, 'insert' | 'update'>` (defined in `libs/common/src/lib/kysely.models.ts`):

```ts
insert: (Insertable<Models[K]>) & { tenant_id: string }; // tenant_id is mandatory on inserts
update: Updateable<Models[K]>;
```

`BaseRepository.add({ row })` / `.addMany({ rows })` / `.update({ tenant_id, id, row })` all take these (`base.repo.ts`). Build the row and assert the shape, as in `teams/controller.ts`:

```ts
const row = { tenant_id: auth.tenant_id, name: input.name, createdby_id: auth.user_id, updatedby_id: auth.user_id }
  as OperationDataType<'teams', 'insert'>;
const created = await repo.add({ row }, trx);
```

## Transactions: `repo.transaction().execute(async (trx) => …)`

`BaseRepository.transaction()` returns the Kysely transaction builder (`base.repo.ts`). Wrap **every multi-table write** in one and thread the `trx` through all repo calls and nested-repo calls so they enlist in the same transaction. Repo methods take an optional trailing `trx?: Transaction<Models>`.

Real multi-table write, `addTeam` in `teams/controller.ts` (inserts the team, its volunteer mappings, and its list mappings, and promotes each member's `volunteer_status` to `active`, all atomically):

```ts
return repo.transaction().execute(async (trx) => {
  await this.ensureVolunteerStatus(auth.tenant_id, volunteerIds, auth.user_id, trx);
  const created = await repo.add({ row }, trx);
  await this.mapRepo.replaceVolunteers({/* ... */}, trx);
  await this.mapListsRepo.replaceLists({/* ... */}, trx);
  return {/* assembled DTO */};
});
```

Throwing an `AppError` inside the callback rolls the whole transaction back. `updateTeam` in the same controller is the same shape for updates.

## Transactional outbox: enqueue jobs inside the same trx

Heavy/async work (email, syncs) is not done inline — it's queued into the `background_jobs` table **inside the business transaction**, so a rollback also discards the job (no ghost jobs). `TransactionalMailService.enqueueMail(options, trx)` does the insert (`lib/mail/transactional-mail.service.ts`); pass it the same `trx`.

Real call site, `cancelAccountDeletion` in `modules/auth/services/lifecycle.service.ts` (clears the scheduled deletion on `authusers` AND queues the confirmation email in one transaction):

```ts
await this.getRepo()
  .transaction()
  .execute(async (trx) => {
    const restored = await this.getRepo().cancelScheduledDeletion(
      { user_id: auth.user_id, tenant_id: auth.tenant_id },
      trx,
    );
    if (!restored) throw new NotFoundError('This account has already been deleted.');

    await this.mailService.enqueueMail(
      { to: authUser.email, tenant_id: auth.tenant_id, ...accountKeptEmail({/* ... */}) },
      trx,
    );
  });
```

A separate worker (`lib/jobs/worker.ts`) polls `background_jobs` (and LISTENs on `background_jobs_channel`) and runs the handlers in `jobs/handlers/`. You only insert; you don't run the work in the request. Other outbox producers: the other services under `modules/auth/services/`, `modules/settings/services/sender-verification.service.ts`, `jobs/handlers/**`.

### When a job is given up: failure hooks

A job stops for good in two places: the catch in `processNextJob` (its handler threw on the last
attempt) and `recoverStaleJobs` (the worker process died on the last attempt). If the job belongs
to a record a user watches (an import, an export, a receipt PDF, a mailbox connection, a
newsletter, a household being located), that record must stop reading "in progress".

Declare that next to the handler as a `JobFailureHook` (`lib/jobs/job-failure-hook.ts`) and list
it in `jobs/failure-hooks.ts`. Both give-up paths call `runPermanentFailureHooks`, so a job type
cannot be handled in one and forgotten in the other (receipts and mailbox sync were, until
2026-12-19). `cause` is `'attempts-exhausted'` or `'worker-died'`; set
`requiresRowMarkedFailed: true` when the hook would stop work another worker may be finishing.
Never add a per-job-type `if` to `worker.ts`. Spec: `lib/jobs/worker.failure-hooks.spec.ts`.

A recurring job that visits every workspace logs a failing workspace and goes on with the others.
After the last one it calls `throwIfWorkspacesFailed(what, failedTenantIds)`
(`lib/jobs/failed-workspaces.ts`), so the job is tried again and ends as failed, not as completed.
Use it only for work that is safe to do twice.

### Where job code lives

- `lib/jobs/` — the worker, claiming, retries, payload schemas. Imports no feature module.
- `jobs/handlers/*.handlers.ts`, `jobs/job-handlers.ts` (dispatch), `jobs/failure-hooks.ts` — the
  handlers. They import feature modules freely; that is what they are for.
- The worker receives the handlers through `lib/jobs/job-runtime.ts` (`setJobRuntimeLoader`,
  called in `main.ts` and `src/test-setup/job-runtime.ts`).

## Telling other modules something happened: announce an event

A module that creates a person, adds a tag, records a first gift, registers someone for an event
and so on does **not** import the workflows or Zapier module. It announces what happened:

```ts
import { emitDomainEvent } from '../../lib/domain-events';

await emitDomainEvent({ type: 'person.created', tenantId, personId, origin: 'web_form' }, trx);
```

- Event types are the `DomainEvent` union in `lib/domain-events.ts`. Add a member there for a new
  kind of event.
- Reactions are registered in `modules/event-subscribers.ts` (automations via
  `WorkflowsController.trigger…`, Zapier via `queueZapierTrigger`). Add a new reaction there.
- Delivery is in-process and awaited. Pass your open transaction as the second argument and the
  reaction's writes commit or roll back with yours. Nothing is stored; a reaction that must run
  later queues a `background_jobs` row itself.
- Every subscriber runs even if an earlier one throws; the first error is then thrown. Wrap the
  call in try/catch where the reaction is best-effort (most call sites do).
- Zapier is told about every announced `person.created` and `person.tag_added`, whatever the
  `origin` (CRM/API, public form, event registration, volunteer signup; the public pages were
  added 2026-12-19 on the operator's decision). When the announcer gives no person row or tag
  type, the subscriber reads it through the caller's transaction. Bulk imports announce no event,
  so an imported person does not notify Zapier.
- Notifications are not events: call `NotificationsRepo.pushNotification` directly.
- `installDomainEventSubscribers()` must run once per process (`main.ts`,
  `src/test-setup/domain-events.ts`). A new entry point that announces events must call it, or
  `emitDomainEvent` throws.

## Where queries and cross-module calls go

- **Queries live in repositories.** No `controller.ts` builds a Kysely query (`selectFrom`,
  `insertInto`, `updateTable`, `deleteFrom`). Add a named method to a repository in the same
  module's `repositories/` folder and call it, passing the transaction when there is one. A query
  on a table another module owns still goes in your own module's repository (several modules have
  a `*-related-records.repo.ts` for this).
- **Another module calls a service, never a controller.** Do not write `new XController()` inside
  `modules/` or `lib/`. Modules that others call expose a class under `services/` that is built
  with no arguments: `DonationsService`, `BillingWebhookService`, `ListsService`,
  `PersonsReadService`, `CurrentCampaignService`, `HouseholdsService`, `DeliveryRequestsService`,
  `CompanionSessionService`. The controller keeps the same public methods and delegates to its
  service, so routers are unchanged. To expose another method, move its body into the service and
  leave a delegating method on the controller.
- Job handlers under `app/jobs/` may still construct controllers; that folder is where modules are
  wired together.
- A spec that needs to replace such a method spies on the service prototype
  (`vi.spyOn(DonationsService.prototype, 'createCheckoutSession')`), which intercepts calls made
  through the controller as well.

## What one workspace may use at once

One process serves every workspace, so each shared resource has a limit per workspace:

| Limit                                                                      | Where                                       | Above it                                        |
| -------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------- |
| 4 signed-in tRPC calls running; 200 more wait in order, each at most 15 s  | `lib/request-slots.ts`, used by `isAuthed`  | `TooManyRequestsError`                          |
| 8 of the 11 pool connections (requests, REST routes and jobs); 5 s waiting | `lib/base.repo.ts` (`workspaceConnections`) | an ordinary error, so that jobs are tried again |
| Jobs running at once                                                       | `lib/jobs/job-claim.ts`                     | the job waits; other workspaces' jobs go on     |
| People per automation run: 500, the workspaces take turns                  | `jobs/handlers/workflows.handlers.ts`       | the next run starts at once                     |

- A call made from inside a call keeps the place it already has.
- A procedure that waits long for an outside service and needs no database meanwhile gives its place
  to the next call: `await withoutRequestSlot(() => slowOutsideCall())`. Never call it with a
  transaction open.
- Within a priority, the job that has been due longest is claimed first.
- A process uses at most 14 database connections: 11 pool, 2 `LISTEN`, 1 health check. A release runs
  two processes, and the server allows 35.

## Module boundaries: `local/no-new-cross-module-import`

`nx lint backend` rejects an import from one `modules/<a>/` into another `modules/<b>/`, and from
`lib/` into any module, unless the pair is in `apps/backend/module-import-baseline.json` (the 110
pairs that existed on 2026-12-19). The baseline only shrinks: after untangling an import run
`node tools/eslint-rules/module-import-pairs.cjs --write`; `modules/module-import-baseline.spec.ts`
fails if a stale pair is left in. Never add a pair. If the rule stops you: announce an event, move
the shared code to `lib`, or put code that needs several modules in `jobs/` or the wiring files
(`modules/trpc.ts`, `modules/event-subscribers.ts`), which the rule does not check.
`@nx/enforce-module-boundaries` cannot do this job: modules are folders in one Nx project.

## Raw `TRPCError`: `local/no-new-raw-trpc-error`

`nx lint backend` rejects `new TRPCError(...)` in a non-spec file under `modules/**` or `jobs/**`
when the file has more of them than `apps/backend/trpc-error-baseline.json` records for it (path
below `src/app/` -> count; about 100 in 16 files on 2026-12-19; a file that is not listed is
allowed none). When a file is over its count, every `new TRPCError` in it is reported. The numbers
only go down: after converting a call site to an `AppError` subclass run
`node tools/eslint-rules/trpc-error-counts.cjs --write`; `modules/trpc-error-baseline.spec.ts`
fails if a number is left higher than the file's real count. Never raise a number or add a file.
Not checked, by path: `src/trpc.ts`, `errors/**` and `lib/**` (they are the tRPC layer or shared
code below it, including the plan check in `lib/plan-gate.ts`) and specs.

## Non-goals — owned by other skills

- **Tenant scoping** (every query `.where('tenant_id', ...)`, the `no-unscoped-db-query` lint rule): `pplcrm-tenant-safety`.
- **Zod schema conventions** (`AddXObj`/`UpdateXObj`/`XObj`, `@common` helpers): `pplcrm-schemas-validation`.
- **Migrations / schema changes** for new tables: `pplcrm-migrations`.
- **Scaffolding a whole new entity** end-to-end (schema→migration→router→frontend): `pplcrm-add-entity` — this skill is the tRPC-layer detail it links to.
- **Lint/commit gate** (`no-floating-promises`, `no-misused-promises`, nx-lint vs pre-commit): `pplcrm-quality-gate`. After changes, run `/verify` then the quality gate.
