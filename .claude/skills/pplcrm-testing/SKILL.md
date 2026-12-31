---
name: pplcrm-testing
description: "Writing and running Vitest unit tests, isolating backend specs that share one Postgres, and why a spec can pass `nx lint` yet be rejected by the pre-commit hook. USE WHEN adding or editing a `*.spec.ts`, running project tests, mocking with `vi.spyOn`/`vi.fn`, or chasing a backend spec that only fails when the whole suite runs. EXAMPLES: 'how do I run just one test file', 'mock the mail service in a backend test', 'this spec passes alone but is flaky in CI'."
---

# Testing in pplCRM (Vitest)

## The runner: Vitest is live, Jest is dead weight

Every `test` target runs **`vitest run`** in the project's own directory (the `project.json` of
backend, frontend, companion, website, common, uxcommon and edge-workers — the last is `infra/` —
each define `"command": "vitest run"` with the project as `cwd`).
Root `nx test` fans out to all seven via an `nx:noop` target in the root `project.json`.

Per-project Vitest config lives in `apps/backend/vite.config.ts`, `apps/frontend/vite.config.ts`, `apps/companion/vite.config.ts`, `apps/website/vite.config.ts`, `libs/common/vite.config.ts`, `libs/uxcommon/vite.config.mts` and `infra/vitest.config.ts`. The root `vitest.config.ts` only aggregates frontend + companion + uxcommon for editor/workspace runs. Backend runs `environment: 'node'`; frontend runs `environment: 'jsdom'` with `setupFiles: ['src/test-setup.ts']`, and in the `America/Toronto` time zone on every machine (`TEST_TIME_ZONE` in its vite config — a spec cannot change the zone by assigning `process.env.TZ`).

**There is no Jest.** The Jest packages, `jest.config.ts`, `jest.preset.cjs`, the per-project jest configs and the `globalThis.jest = vi` shims in the test-setup files were removed on 2026-12-20. Write Vitest (`vi.fn`, `vi.spyOn`), never `jest.fn`.

## Write only tests that can catch a real problem

Owner's rule (2026-12-25), details in `docs/TESTING.md` §7 and §10. Do not write, and delete when you meet them:
"should create" tests; tests that a service hands its argument unchanged to a mock and returns what the mock
returned; tests that a CSS class or an icon is present. Keep contrast, label and behaviour tests, and service
tests where the service adds an option, reshapes data, chooses between calls or handles a failure.

A confirmed defect that is not fixed in the same change is recorded as `it.fails` with a comment starting
`KNOWN DEFECT <ID>`, next to a passing control test on the same fixtures — never `it.skip` or `it.todo`
(`docs/TESTING.md` §6). `grep -rn "KNOWN DEFECT" apps libs` is the live register; whoever repairs the defect
changes `it.fails` to `it` in the same commit. The same document lists what each kind of change must be
tested with (§3).

## Where specs live and how to run them

Specs sit **next to their source** as `<name>.spec.ts` (not in a separate `__tests__` dir). Vitest `include` glob is `{src,tests}/**/*.{test,spec}.{...ts...}` (`apps/backend/vite.config.ts`). Real examples:

- `apps/backend/src/app/modules/tasks/trpc.router.spec.ts` (beside `trpc.router.ts`)
- `apps/frontend/src/app/experiences/users/ui/user-view.spec.ts` (beside `user-view.ts`)

Run commands:

```bash
npx nx test backend            # whole backend suite
npx nx test frontend           # whole frontend suite
npx nx test                    # all seven unit projects
# single file — run vitest from the project dir (matches the configured cwd):
cd apps/frontend && npx vitest run src/app/layout/favourite-toggle/favourite-toggle.spec.ts
```

Run the `nx test` commands through `tools/quiet.sh` (`tools/quiet.sh npx nx test backend`), as CLAUDE.md §0a requires: one result line, and the last 40 lines of output only on failure.

Backend specs need Postgres reachable — `apps/backend/vite.config.ts` loads the gitignored repo-root `.env.test` and passes its DB values on in `test.env`, so the database named there must exist locally.

**Coverage ratchet (CI-enforced for four projects):** verify.yml runs frontend, common, uxcommon and companion with `--coverage`, which enforces the thresholds in each project's vite config. Backend has thresholds too (`apps/backend/vite.config.ts`, counted over every source file) but CI does not enforce them yet: the suite passes under `--coverage` on a developer machine, and that has not been tried on the CI runner. If your change deletes tests or adds untested code in one of the four gated projects, check before pushing: `tools/quiet.sh npx nx test common --args=--coverage` (same for `frontend` / `uxcommon` / `companion`).

**Trap: `nx test backend --args="apps/backend/src/..."` reports success while running ZERO tests.** Vitest's cwd is `apps/backend`, so a repo-root-prefixed path filter matches no files — and the config sets `passWithNoTests: true`, so the run prints success anyway. A whole batch of specs was once "verified" this way without ever executing. Path filters must be `src/`-relative (`--args="src/app/modules/x/y.spec.ts"`), and after any filtered run, confirm the reported test count is non-zero and plausible for the file.

**Rebuilding the test DB:** if `globalSetup` dies with `corrupted migrations` (e.g. a new migration file sorts before one already applied — happens with in-flight work in a shared worktree), drop and re-provision the disposable test DB; the next run rebuilds the schema from the baseline: `psql -U "$(whoami)" -d postgres -c 'DROP DATABASE IF EXISTS pplcrm_test' && apps/backend/scripts/setup-test-db.sh` (check `pg_stat_activity` for open connections first).

## Backend isolation: one shared Postgres, spec files in parallel

There is no DB mocking layer — every backend spec hits the same local database, and Vitest runs spec _files_ concurrently. Two helpers in `apps/backend/src/app/lib/test-utils/` cover the two different ways that bites. **A spec that passes alone but fails in a full run is almost always one of these.**

**Default: `useTestTransaction()`** (`db-test-isolation.ts`) — opens a real transaction before each test and always rolls it back, so writes vanish even when the test throws, and are never visible to another file. Pass `ctx.trx` into the code under test. Reach for this first; hand-rolled `afterEach` deletes leak rows whenever a test fails or the process is killed.

```ts
const ctx = useTestTransaction();
it('adds a row', async () => {
  await repo.add({ row: { ... } }, ctx.trx);
});
```

**When rollback can't help: `useExclusiveDbLock(key)`** (`exclusive-db-lock.ts`) — for code that reads or sweeps a table _globally_, where the contention is between files, not tests. `claimNextPendingJob` picks the lowest-id runnable row in the whole `background_jobs` table, so a `pending` row another spec file committed mid-run is a real claimable job: it breaks the FIFO assertion _and_ gets stolen from the file that inserted it. A whole-table statement selected by age is the other qualifying case, and it fails in both directions — it can delete another file's rows, and it blocks on rows a concurrent claimer holds open, which shows up as a test timeout rather than a wrong value. Every file touching that resource takes the same advisory-lock key and they take turns; the rest of the suite stays parallel. Call it once at file top level, outside any `describe`:

```ts
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);
```

Keys live in `DB_TEST_LOCKS` — add one per shared resource, never reuse an unrelated file's. The lock is held by a transaction (`startTransaction()` pins one pooled connection) and taken with `pg_advisory_xact_lock`, so it releases on rollback _and_ on a mid-run crash — a wedged file can't block the next run.

`DB_TEST_LOCKS` in `exclusive-db-lock.ts` is the source of truth for which files hold what; `grep -rn useExclusiveDbLock apps/backend/src` gives the live list. As of 2026-12-30 there are four keys:

| Key                    | Holders                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BACKGROUND_JOB_QUEUE` | 34 files. The queue as a whole: the `lib/jobs/job-claim*.spec.ts` and `lib/jobs/worker.*.spec.ts` files, `jobs/job-handlers.spec.ts`, `jobs/scheduled-jobs.spec.ts`. Whole-table age sweeps: `jobs/handlers/maintenance.{detached-emails,exports-retention,prune-retention}.spec.ts`. The `ops_watchdog` row of `ops_heartbeats`: `health-routes.spec.ts` and the two `jobs/handlers/ops.handlers.{backlog,findings}.spec.ts`. The rest are specs that run the worker or count queued jobs on the database (newsletter, import, geocoding, application-fee and deletion handlers among them) |
| `RECEIPT_COUNTERS`     | 8 files. `jobs/handlers/receipts.handlers.spec.ts`, `receipts.handlers.portions.spec.ts` and `receipts.year-end-rerun.regression.spec.ts`; `modules/donations/receipts/{controller,cancel-reissue-refusals,receipt-corrections}.spec.ts`; `modules/donations/repositories/receipt-counter.spec.ts`; `modules/demo/demo-removal-office.spec.ts`                                                                                                                                                                                                                                               |
| `DUE_ENROLLMENTS`      | 9 files that run `handleProcessDripWorkflows` on the database, which takes the due `workflow_enrollments` rows of every workspace: six under `jobs/handlers/` (`workflows.handlers.*.spec.ts`, `automation-during-merge.spec.ts`), `modules/workflows/controller.step-save-race.spec.ts`, `modules/canvassing/companion-person-created.spec.ts`, `modules/companion-access/join-person-created.spec.ts`                                                                                                                                                                                      |
| `SCHEDULED_DELETIONS`  | 5 files that run `performScheduledDeletions`, which erases every workspace and user whose deletion is due: the four `jobs/handlers/deletions.*.spec.ts` and `lib/statement-timeout.operations.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                       |

## What every backend spec file gets before it runs

`apps/backend/vite.config.ts` lists three `setupFiles`. `src/test-setup/tenant-scope.ts` lets a
spec read and write every workspace's rows directly; requests through the HTTP server and blocks
under `runWithTenant` stay limited as in production. The other two stand in for what `main.ts`
does at startup, because specs construct controllers and the worker directly:

- `src/test-setup/domain-events.ts` calls `installDomainEventSubscribers()`, so `emitDomainEvent`
  reaches automations and Zapier. Without it an announced event throws.
- `src/test-setup/job-runtime.ts` gives the worker its job handlers through
  `setJobRuntimeLoader(() => import('../app/jobs/runtime'))`. The handlers load on the first job a
  spec processes, so `vi.mock('../../jobs/job-handlers', …)` in a worker spec still takes effect.

**Keep both files free of top-level imports that load `lib/base.repo`.** Four spec files replace
the pg pool before `base.repo` is first imported (`base.repo.connection-loss.spec.ts`,
`statement-timeout.spec.ts`, `statement-timeout.operations.spec.ts`,
`duplicate-maintenance.service.spec.ts`); a setup file that loads it first makes 24 of their tests
fail with "base.repo.ts did not construct a pg Pool". That is why `modules/event-subscribers.ts`
imports the pool and the reacting modules inside its handlers, not at the top of the file.

## Mocking conventions (copy these — they're real)

**Backend, no TestBed** — mock with `vi.spyOn` / `vi.fn().mockReturnThis()` and drive tRPC through `Router.createCaller(...)`. From `apps/backend/src/app/modules/tasks/trpc.router.spec.ts`:

```ts
import { vi, describe, it, expect, beforeEach } from 'vitest';
// ...
vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue({
  selectFrom: vi.fn().mockReturnValue(mockQB),
} as any);
// ...
const caller = TasksRouter.createCaller({ auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any } as any);
const result = await caller.update({ id: '1', data: { assigned_to: '3' } });
```

**Frontend components** — Angular `TestBed.configureTestingModule` with `providers: [{ provide: Service, useValue: mockObj }]`, mocks built from `vi.fn()`. See `apps/frontend/src/app/experiences/users/ui/user-view.spec.ts`. Standalone components go in `imports:`, not `declarations:`.

A stand-in `ActivatedRoute` for a page with tabs or a grid needs `queryParamMap`: spread
`NO_ADDRESS_PARAMS` from `apps/frontend/src/app/testing/no-address-params.ts` into it.

`as any` casts are intentionally allowed in specs — the root ESLint config turns off `no-explicit-any` for `**/*.spec.ts`. That exemption is spec-only; the promise rules below are **not** exempted.

**Never write `// eslint-disable-next-line @typescript-eslint/no-explicit-any` in a frontend spec.** It is redundant (the rule is already off there) and it is a hard **error** under `nx lint frontend`: that project's config doesn't register the rule at all, so the directive fails with `Definition for rule '…' was not found`. The plain `eslint` the pre-commit hook runs accepts it, so this passes the hook and breaks `nx lint` — the mirror image of the gap described below, and a reason to run both. Just write the `any`.

### Components that extend `TRPCService`

Some components (e.g. `experiences/settings/billing/billing-settings.ts`) call tRPC directly instead of going through a service. `api` is built in the `TRPCService` constructor, so it can't be swapped via `providers:` — assign it on the instance, and do it **before the first `detectChanges()`**, because that's when `ngOnInit` fires its first queries:

```ts
const fixture = TestBed.createComponent(BillingSettingsComponent);
(fixture.componentInstance as any).api = mockApi; // ← before detectChanges
fixture.detectChanges();
await fixture.whenStable();
```

The base class also injects `Router`, `ErrorService` and `TokenService`; providing a mock `Router` is usually enough (the other two resolve fine on their own).

### `window.location` cannot be stubbed in jsdom

Both `window.location` and `Location.prototype.href` are non-configurable in the jsdom we run, so `Object.defineProperty`, `vi.spyOn(window, 'location', 'get')` and `vi.stubGlobal('location', …)` all throw `Cannot redefine property`. Assigning `location.href` doesn't throw, but it never changes the value and prints a `Not implemented: navigation` stack per test.

So code that redirects the browser needs a one-line seam to be testable — see `redirectTo()` in `billing-settings.ts`, which both the Stripe Checkout and portal handoffs go through, and which the spec replaces with `vi.spyOn(component as any, 'redirectTo')`.

A spec that replaces a component's `imports` must include `Menu` and `MenuTrigger`
(`@uxcommon/directives/menu.directive`) when its template has a menu.

### General failure messages appear after a hold

`ErrorService` holds a general failure message for `GENERAL_ERROR_HOLD_MS`
(`libs/uxcommon/src/components/alerts/held-errors.ts`) so that the page can report the failure
itself. A spec that expects the general message must use fake timers and advance by that constant;
asserting right after the rejected call finds nothing.

### The async-callback gotcha (this is where specs break the commit)

Specs are full of callbacks passed into void-return slots (`mockImplementation`, event handlers, array callbacks). Passing an `async`/Promise-returning function there trips `@typescript-eslint/no-misused-promises`. **The fix that this repo already uses**: give the callback an explicit `: void` return and do the work synchronously. Real example from `apps/backend/src/app/modules/auth/trpc.router.spec.ts`:

```ts
const mailSpy = vi.spyOn((controller as any).mailService, 'sendMail').mockImplementation((msg: any): void => {
  const match = String(msg?.text ?? '').match(/\b(\d{6})\b/);
  if (match) sentOtp = match[1];
});
```

Only reach for `async` in `mockImplementation` when the caller actually awaits the result (e.g. the mocked `upsert` in `apps/frontend/src/app/experiences/settings/settings-page.spec.ts`, whose return value is awaited).

## Why a spec passes `nx lint` but the commit hook rejects it

This is the single most common surprise: `nx lint` and the pre-commit hook load **different
ESLint configs**, and for frontend/companion/uxcommon the promise rules (`no-floating-promises`,
`no-misused-promises`) only exist on the hook's path. The full mechanism (which project configs
spread the root config, verification table) is owned by `pplcrm-quality-gate` — read it there.

**Practical rule:** before committing a spec, run the hook's actual command on it, not `nx lint`:

```bash
tools/quiet.sh npx eslint -c eslint.config.cjs <your-spec>.spec.ts --report-unused-disable-directives-severity=off
```

If that exits 0, the pre-commit hook will pass. Green `nx lint` alone does not guarantee it.

## Non-goals

- **The three promise/async rules in depth** (before/after fixes, the full nx-lint-vs-hook command sequence): owned by `pplcrm-quality-gate`. This skill only covers how that gap manifests _in specs_ and the one-line verify command.
- **Multi-tenant query scoping** (`local/no-unscoped-db-query`): owned by `pplcrm-tenant-safety`. Note that rule ignores `**/*.spec.ts`, so tenant scoping is not lint-enforced in tests — scope test cleanup yourself.
- **What to build** (schemas, routers, components you're writing tests _for_): `pplcrm-schemas-validation`, `pplcrm-trpc-backend`, `pplcrm-angular-components`.
- **Running/verifying the app end-to-end**: use the `/verify` and `/run` commands.

## A frontend spec times out only when the output is in colour

Node 22 has a bug: printing an error in colour never ends when a line of its stack has a path like
`/node_modules/name` with no slash after the name. `nx` turns colour on, so specs that reach
`console.error(err)` timed out through `nx test frontend` (or the worker ran out of memory) and passed with plain
`vitest run`. Node 24 and 26 do not have it. The repo runs on Node 26 (`.nvmrc`, CI, the backend image), so check
`node -v` first. The frontend `test` target also turns colour off, for machines still on Node 22.
