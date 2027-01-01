---
name: pplcrm-quality-gate
description: "Why `nx lint` passing does NOT mean the pre-commit hook will pass, and how to verify a change the way the hook actually does. USE WHEN preparing to commit, when a commit was rejected by the pre-commit hook after lint looked clean, or when fixing @typescript-eslint/no-floating-promises or no-misused-promises. EXAMPLES: 'before committing', 'nx lint passed but the hook rejected it', 'no-misused-promises on my event handler'."
---

# pplcrm Quality Gate

## The one thing to know

**`nx lint <project>` and the pre-commit hook enforce DIFFERENT rules. A green `nx lint` does not mean the hook will pass.** This is not a caching or stale-file problem — the two commands load different ESLint config files.

- The pre-commit hook's **first** step (`.husky/pre-commit` → `npx lint-staged`) runs `eslint -c eslint.config.cjs --fix` and then `prettier --write` on each staged `*.{ts,html}` file, one after the other (they ran at the same time until 2026-12-18, and a commit could pass the hook with a file that fails `prettier --check`). The `-c` forces the **root** `eslint.config.cjs` for every file. It is required since ESLint 10 (2026-12): without it ESLint uses the config file **nearest each linted file**, so a frontend, companion or uxcommon file would get its project config and the promise rules below would silently stop applying. The CI changed-files step in `.github/workflows/verify.yml` passes the same `-c`. The root config declares the type-aware rules:
  ```
  '@typescript-eslint/no-floating-promises': 'error',
  '@typescript-eslint/no-misused-promises': 'error',
  ```
- `nx lint <project>` runs `eslint '<project>/**/*.ts' ...` (an inferred `@nx/eslint/plugin` target since Nx 24; the patterns and the `command: "eslint"` override live in each `project.json`, and the globs must stay single-quoted or the shell expands `**` one directory deep). ESLint 10 then loads the **project-local** config (e.g. `apps/frontend/eslint.config.cjs`). Whether that enforces the root's promise rules depends on whether the project config spreads the root config in — and the six linted projects are split:
  - **backend** and **common**: their configs spread in the root config (`...require('../../eslint.config.cjs')`), so `nx lint backend` / `nx lint common` enforce the promise rules **and** their own project rules. For these two, `nx lint` is a superset of the hook.
  - **website**: it has no `eslint.config.cjs` of its own, so the nearest config for its files is the root one and `nx lint website` enforces the root rules.
  - **frontend**, **companion** and **uxcommon**: their configs do **not** spread the root, so under `nx lint frontend` / `nx lint companion` / `nx lint uxcommon`, `no-floating-promises` and `no-misused-promises` are **not enforced at all**. This is where the gap still lives. (They aren't merged yet because the root config has pre-existing errors in frontend and uxcommon files that would surface — the list is under "CI runs this gate now" below. Fixing those and spreading the root config there too is the intended follow-up.)
- The hook's **second** step (added 2026-07-30) runs `npx nx lint backend` when — and only when — the staged set contains a file matching `^apps/backend/src/.*\.ts$`. Rationale: `local/no-unscoped-db-query` lives only in `apps/backend/eslint.config.cjs`, so before this step a Kysely query missing its `.where('tenant_id', ...)` filter could reach a commit with nothing objecting. ~25s uncached, near-instant on an Nx cache hit. Frontend is deliberately **not** gated this way — its project config carries no security rule worth 25s on every commit.
- The root config also has `local/no-raw-error-text` for the frontend, the companion app and uxcommon (not specs): a caught error's own text (`err.message`, `String(err)`, `${err}`) must not reach a toast, an error signal, a dialog or a plain `new Error(...)`. Use `getUserErrorMessage(err, 'We couldn’t …')`. Like the promise rules, it runs in the hook and in the changed-files step of `verify.yml`, not in `nx lint frontend`. What it finds and what it misses (templates, text returned from a function) is in the header of `tools/eslint-rules/rules/no-raw-error-text.cjs`; its test is `apps/frontend/src/app/services/api/raw-error-text-rule.spec.ts`. An error class whose text is always written for people goes in `safeErrorClasses`.
- The root config sets `@typescript-eslint/no-explicit-any` to `error` (it only warned until 2026-12-26), off for `**/*.spec.ts` and `**/_migrations/**/*.ts`. Same split as the promise rules: the hook, the changed-files step of `verify.yml`, `nx lint backend`, `nx lint common` and `nx lint website` enforce it; `nx lint frontend` / `companion` / `uxcommon` do not. What to write instead is in **`pplcrm-any-exceptions`**.

Verified with a throwaway file containing one floating promise:

| Command                                                           | Result                                            |
| ----------------------------------------------------------------- | ------------------------------------------------- |
| `npx eslint -c eslint.config.cjs <file>` (root config, = hook)    | **error** `no-floating-promises`                  |
| `npx eslint <file>` without `-c` (ESLint 10: nearest config)      | did **not** report it for an `apps/frontend` file |
| `npx nx lint frontend` on the same file under `apps/frontend/src` | did **not** report it                             |
| `npx nx lint backend` on the same file under `apps/backend/src`   | **error** — backend now composes the root config  |

## Verify the way the hook does (authoritative)

Run plain ESLint from the repo root on exactly the files you changed, with the same flag lint-staged uses (see `lint-staged` in the root `package.json`):

```bash
npx eslint -c eslint.config.cjs <changed-file-1> <changed-file-2> --report-unused-disable-directives-severity=off
```

If that exits 0, the pre-commit hook's `*.{ts,html}` step will pass. If you touched anything under `apps/backend/src`, also run `npx nx lint backend` — the hook now runs it for you, so a failure there rejects the commit rather than surfacing later. The full CLAUDE.md pipeline (`prettier --write .`, `nx lint frontend`, builds, tests) is still required before a PR; the hook covers formatting, the promise rules, and backend tenant-scoping, but not `nx lint frontend`, the builds, or the test suites.

Run every command on this page through `tools/quiet.sh`, as CLAUDE.md §0a requires — `tools/quiet.sh npx eslint -c eslint.config.cjs <files> --report-unused-disable-directives-severity=off`. It prints one labelled success/failure line and shows the last 40 lines of output only on failure. Do **not** hand-write a `>"$TMPDIR/x.log" 2>&1 && echo ... || { ...; }` suffix instead: that form prompts for permission on every run, because the `$TMPDIR` expansion, the `&&`/`||` segments and the `{ ...; }` group defeat the `Bash(npx eslint*)`-style prefix rules. Spell the helper exactly `tools/quiet.sh`, which is what the allow rule and the `sandbox.excludedCommands` entries in `.claude/settings.json` match.

## Claude Code hooks (editor-side, `.claude/settings.json`)

Three hooks run inside Claude Code sessions; scripts live in `tools/claude-hooks/` (not `.claude/hooks/`, which the sandbox denies writes to). They are a convenience layer, **not** a substitute for the git hook — a human editing in another editor gets none of them.

| Hook                    | Event                | What it does                                                                                                              |
| ----------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `protect-generated.mjs` | PreToolUse on edits  | Denies hand-edits to `apps/*/STRUCTURE.md`, `_migrations/schema.sql`, `0001_baseline.ts`, `apps/website/src/generated/**` |
| `format-file.mjs`       | PostToolUse on edits | `prettier --write --ignore-unknown` on the edited file (~0.1s), so the tree already matches lint-staged's output          |
| `sync-reminders.mjs`    | PostToolUse on edits | Injects the CLAUDE.md keep-in-sync obligations (website claims, Help Center, notification checklist) keyed by path        |

Per-edit **eslint** is deliberately absent: one type-aware backend file costs ~26s — the same as linting the entire project, because the cost is the TypeScript project service, not the file. That belongs at commit time, which is what the hook's second step does.

Heads-up on **pre-existing failures** — check whether the flagged lines/tests are yours before burning time:

- ~~`nx lint backend` fails on 2 `donation_pledges` `no-unscoped-db-query` errors~~ — fixed; `nx lint backend` passes clean as of 2026-07-21.
- ~~`nx test backend` has 18 pre-existing failing tests (web-forms/events/volunteer-events public-submission specs)~~ — fixed; those all pass as of 2026-07-24. `job-claim.spec.ts` can still fail in the full parallel run but passes in isolation (test-parallelism flake).
- ~~`nx test frontend` has **2 pre-existing failing tests** (`services/api/user-message.spec.ts`, `layout/sidebar/sidebar.spec.ts`)~~ — both pass as of 2026-07-25; `nx run-many -t test -p frontend backend common uxcommon` is fully green (1188 tests).
- ~~Deploy CI has **no test step**, which is how broken specs land on main.~~ — fixed 2026-07-25, see below.

## Diagnostic-free target failures under Claude Code's sandbox (2026-07-30)

A sandboxed nx target can fail printing nothing usable:

```
❯ Building...
/*! 🌼 daisyUI 5.5.23 */

 NX   Running target build for project companion failed
```

**Do not read a missing diagnostic as proof the cause is environmental.** The first time this was
investigated the cause was a real bug in a checked-in config file (cause 1 below), and "it's the
sandbox" would have shipped it. Get the real error before concluding anything:

```bash
NG_BUILD_MAX_WORKERS=1 npx nx build <project> --skip-nx-cache
```

Nx's default parallelism turns the underlying failure into a ~100-line esbuild goroutine dump
(`fatal error: all goroutines are asleep - deadlock`) — that is the Go binary parked in
`sendRequest` waiting on a Node process that already died, not a bug in esbuild. Serialised to one
worker, a _deterministic_ error prints; `--verbose` alone does not do this. It is a diagnostic, not
a workaround — it does nothing for cause 2 (0/3 sandboxed companion builds with one worker).

### 1. `existsSync` + `process.loadEnvFile` in a vite config — real bug, fixed in code

```
NX   Failed to process project graph.
   - apps/backend/vite.config.ts:
     Error: ENOENT: no such file or directory, open '.../.env.test'
         at process.loadEnvFile (node:internal/process/per_thread:360:7)
         at buildViteTargets (node_modules/@nx/vite/dist/src/plugins/plugin.js:113:29)
```

The sandbox denies **reading** `.env*` but still permits `stat`, so an `existsSync` guard returns
`true` and `process.loadEnvFile` then throws. Two consequences worth remembering:

- `@nx/vite` evaluates **every** vite config to infer targets during project-graph construction, so
  the backend's config took down an unrelated `nx build frontend`. Every nx command builds the
  graph, so this class of bug breaks `test` and `lint` too — never scope its workaround to builds.
- Presence never implies readability. Env-file loading in this repo is best-effort and belongs in a
  `try`/`catch` — see [apps/backend/vite.config.ts](../../../apps/backend/vite.config.ts) and the
  older, correct [global-setup.ts](../../../apps/backend/src/test-setup/global-setup.ts).

### 2. LMDB + POSIX named semaphores — why Angular builds die silently

`open()` from `lmdb` dies **silently on SIGABRT (exit 134)** inside the sandbox — for a fresh path
and for an existing `angular-compiler.db` alike — and succeeds unsandboxed. `@angular/build` wraps
`new LmdbCacheStore(...)` in a `try`/`catch` (`esbuild/angular/compiler-plugin.js`), but
`LmdbCacheStore#ensureCacheFile()` opens **lazily** on the first `get`/`has`, outside that catch, so
the abort is uncatchable and stderr stays empty. `angular-compiler.db` keeps its old mtime (or sits
at 0 bytes) after a failed run, while `.tsbuildinfo` beside it updates — that pair is the fingerprint.

Measured 2026-07-30, `--skip-nx-cache`, all inside the sandbox:

| target               | plain                   | `CI=1`  |
| -------------------- | ----------------------- | ------- |
| `nx build frontend`  | red (0/3 in a row)      | **3/3** |
| `nx build companion` | red (0/3; 0/3 1-worker) | **3/3** |
| `nx build backend`   | **2/2 green** (no LMDB) | n/a     |

Across the session: **3 greens in 14** sandboxed Angular build runs without `CI=1`, **8/8 with it**.
It is intermittent, so one green proves nothing — that is what makes it so easy to misattribute.

`CI=1` disables Angular's persistent cache (`utils/normalize-cache.js`, default
`environment: 'local'`), removing the LMDB path entirely; the db mtime confirms it is never opened.
Use it when you want a build **and** the sandbox. Non-Angular targets are unaffected.

### 3. `nx test backend` cannot read `.env.test` (deterministic)

Fails every time in the sandbox, but loudly and honestly:

```
Error: Refusing to run the backend test suite against database "": ... Fix DB_NAME in .env.test
```

`.env.test` is read-denied, so after fix 1 the load is skipped silently and the globalSetup guardrail
sees an empty `DB_NAME`. Nothing is wrong with the suite — unsandboxed it is **133 files / 1340 tests
green** (2026-07-30). Either run it unsandboxed (it is in `sandbox.excludedCommands`) or export the
creds into the shell first. Do not "fix" this by allow-reading `.env.test`; it holds `JWT_SECRET` and
`SHARED_SECRET`. Other projects' tests need no DB and stay sandboxed.

### Why builds and backend tests are excluded from the sandbox

`.claude/settings.json` lists them in `sandbox.excludedCommands` on the strength of the table above,
so they run as they do in a developer's terminal. Never widen those globs to bare
`run-many*`/`affected*` — that silently un-sandboxes `lint` and every other project's `test`. Before
adding a new target, reproduce it at least three times (this failure mode is flaky) and run the
`NG_BUILD_MAX_WORKERS=1` diagnostic, so a real bug like cause 1 does not get papered over.

## CI runs this gate now (2026-07-25)

`.github/workflows/verify.yml` runs **lint / test-backend / test-frontend / coverage-frontend /
test-others / build / e2e**. A pull request runs only the jobs that its files can break (see `changes`
below); a release runs all of them, and a release of only the website runs the website's. In `deploy.yml` the build and the image run beside that gate,
and `migrate` (and so `deploy`) waits for it: a red gate blocks the production deploy. Before this, `deploy.yml` went
from `npm ci` straight to a rollout with no verification at all — which is exactly how the
`frontend-e2e` suite reached **45/55 failing** without anyone noticing.

Things worth knowing about that workflow:

- **The `changes` job decides what a pull request runs**, with the rules in `tools/deploy/changed-parts.mjs`.
  A file without a rule runs everything, as does anything in `libs/common`. `changed-parts.spec.ts` (backend)
  fails when code imports from a part whose change would not test it. It cannot see a test that _reads_ files of another
  part: add those to the rules by hand. A skipped job is normal; only a release of the website alone skips any.
- **`tools/deploy/release-parts.mjs` decides what a release publishes**, from the choice under "Run workflow".
  It refuses the front end alone while `main` has back-end or shared code that production does not run.
- **The `lint` job runs both lint paths**, for the disjoint-rule-set reason this whole skill is
  about. The project-config step is `nx run-many -t lint -p frontend backend common uxcommon companion website`.
  The root-config step is scoped to **changed files** (same as the hook) because, by the count in
  the comment on that step, the repo has 13 pre-existing root-config errors in 6 files —
  `@angular-eslint/no-input-rename` in `sticky-pin.directive.ts`, `no-output-native` in the two
  datagrid filters (`singleselect-filter.ts`, `multiselect-filter.ts`), `side-drawer` and `tagitem`,
  and `no-undef` in `apps/website/tools/social/render.mjs`. Clearing those means renaming
  public component inputs/outputs and updating every template that binds them. Once they're fixed,
  that step can go repo-wide.
- **The `lint` job also checks the names of new migrations** (`tools/deploy/check-migration-names.mjs`)
  against the target branch: a new migration that sorts before one already on main, or an applied
  one that is gone or renamed, fails the job. The other jobs start from an empty database and see
  neither. Details in **`pplcrm-migrations`**.
- **The `test-backend` job runs in three parts** (`--shard`), each on its own runner with its own real
  Postgres, and reuses `apps/backend/scripts/setup-test-db.sh`,
  so it follows automatically if the role model changes. It also sets `ALLOW_MOCK_PAYMENTS` and
  `ALLOW_MOCK_DOMAIN_VERIFICATION` — both fail closed, and `settings/controller.spec.ts` asserts
  against the latter.
- **The `test-frontend` job runs in three parts too**, with the coverage limits off, because one part
  covers a third of the code. `coverage-frontend` joins the parts and enforces the limits. Projects with
  short tests are in `test-others`; common, uxcommon and companion enforce their limits there.
- **The `build` job** builds backend, frontend, companion and website (or the ones that the change can
  break) with the production configuration, then runs `tools/deploy/check-no-help-text.ts`.
- **The `e2e` job runs the whole suite**, eleven tests in four files, none of them stubbed:
  `signin.spec.ts` (sign-in and session life), `authenticated-journey.spec.ts` (sign-up to first use),
  `core-journeys.spec.ts` and `companion-offline.spec.ts` (the phone app without a signal, against a production
  build served by `companion-preview.config.mts`). When you rename a label, button or heading, search `apps/frontend-e2e/src` for the
  old text: that has been the usual cause of a red e2e job.

  Four earlier specs (`persons-grid`, `email-client`, `volunteer-events`, `web-forms`) were **deleted**
  2026-07-25, not repaired: all 33 failures were stale against the two-step-signin rework, and the
  5 that "passed" asserted nothing — three were wrapped in `if (await x.isVisible())` so the body
  was skipped entirely, and the two web-forms ones mocked the whole HTML response and then asserted
  against the markup the test itself had written. They would have passed with the backend deleted.
  The `@smoke` tags mark the highest-value journeys for a future post-deploy production check; they
  do **not** scope the CI step.

  The lesson worth keeping: a vacuously-passing e2e test is worse than a missing one, because it
  reads as coverage. When adding specs here, assert against something the app actually produces —
  if you mock the response you're asserting on, you're testing your own fixture.

- **`prettier --check .` IS a CI gate**: the first step of the `lint` job after `npm ci`, repo-wide.
  The hook formats only staged files and `git commit --no-verify` skips it, so a green hook does
  not prove this step. Run `tools/quiet.sh npx prettier --check .` before a push.
- Stray `vitest` worker processes from an interrupted run can hold test-DB connections and make subsequent backend runs hang until timeout — `pkill -f vitest` before rerunning.

The other lint-staged command is formatting only. It runs after eslint on `*.{ts,html}` and alone on `*.{css,json,md}`:

```bash
npx prettier --write <changed-files>
```

## Spec files: a second, smaller divergence

`nx lint` and the hook also disagree about `*.spec.ts`, which matters because tests are where floating/misused promises are easiest to introduce:

- Root config turns `no-explicit-any` **off** for specs (it is an error everywhere else) but leaves the two promise rules **on** — verified: plain `eslint` on a spec with a floating promise still errors.
- The backend tenant rule explicitly ignores specs: `ignores: ['**/*.spec.ts', '**/src/app/lib/base.repo.ts']` in `apps/backend/eslint.config.cjs`.

Net effect: a frontend/companion/uxcommon `*.spec.ts` can look clean under `nx lint` yet still trip `no-floating-promises` / `no-misused-promises` in the hook. Writing tests is owned by **`pplcrm-testing`** — see it for runner/layout conventions; this skill only covers the lint interaction.

## Real fixes for the two enforced rules

### no-floating-promises — mark fire-and-forget with `void`

From commit `0aefdf29c` ("fix no-floating-promises — prefix fire-and-forget calls with void"), `apps/frontend/src/app/auth/auth-service.ts`:

```ts
// before — Router.navigate returns a Promise nobody awaits → error
this.router.navigate(['/signin']);
// after
void this.router.navigate(['/signin']);
```

Use `void` only when you genuinely don't care about the result. If you need the outcome or error, `await` it (inside an `async` fn) or `.catch()` it instead.

### no-misused-promises — never pass an async callback where `void` is expected

From commit `cc5ee2ad3` ("fix no-misused-promises — sync ngOnInit wrappers, extract async callbacks"), `apps/frontend/src/app/auth/cancel-deletion-page/cancel-deletion-page.ts`:

```ts
// before — async ngOnInit + async setInterval callback both misuse a Promise
public async ngOnInit() {
  this.sessionPollInterval = setInterval(async () => {
    const user = await this.auth.getCurrentUser().catch(() => null);
    if (!user) await this.auth.signOut();
  }, 5000);
}
// after — sync wrapper delegates to a named async method, callback returns void
public ngOnInit(): void {
  void this.loadOnInit();
}
private async loadOnInit(): Promise<void> {
  this.sessionPollInterval = setInterval(() => void this.pollSession(), 5000);
}
private async pollSession(): Promise<void> {
  const user = await this.auth.getCurrentUser().catch(() => null);
  if (!user) await this.auth.signOut();
}
```

The pattern: give the `void`-returning slot (Angular lifecycle hook, `setInterval`, DOM event handler, `mockImplementation`) a **synchronous** callback with an explicit `: void`, and either `void`-launch or extract the async work into a named `async` method.

## Honest note on `require-await`

`@typescript-eslint/require-await` is **not enforced by any config in this repo** — it is absent from the root and every project `eslint.config.cjs`, and an `async` function with no `await` passes plain `eslint` cleanly. If you see a `require-await` complaint it is coming from your editor/tsserver settings, not this repo's gate. Do not spend commit-blocking effort on it unless a real `eslint` run flags it. (The fix, if ever enforced, is trivial: drop the unused `async`, or add the missing `await`.)

## Non-goals

- **Nx executor mechanics / caching** — owned by the global `nx-run-tasks` / `nx-workspace` skills. This skill only covers why the two lint paths differ in _rule set_.
- **The `local/no-new-cross-module-import` rule** (also only in `nx lint backend`; blocks a new import between backend modules, or from `lib` into a module) — owned by **`pplcrm-trpc-backend`** → "Module boundaries".
- **The `local/no-new-raw-trpc-error` rule** (also only in `nx lint backend`; blocks a new `new TRPCError` in backend module and job code, which throws `AppError` subclasses) — owned by **`pplcrm-trpc-backend`** → "Raw `TRPCError`".
- **The `local/no-unscoped-db-query` tenant rule** (which _is_ on in `nx lint` but off for specs) — owned by **`pplcrm-tenant-safety`**.
- **Test structure, runner, and file placement** — owned by **`pplcrm-testing`**; this skill only notes the spec-vs-lint interaction.
- **Running the change to confirm behavior** — use `/verify` after the lint gate is green.
