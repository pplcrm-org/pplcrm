# pplCRM Project Standards

Other files refer to these sections by number. Keep the numbers when you edit.

## 0. Skills: read the matching one first

Project how-tos live in `.claude/skills/<name>/SKILL.md`: verified paths, commands and examples. Read the matching skill before searching the code. If your change makes a skill wrong, update it in the same change. If you had to work out a recurring task that no skill covers, write one.

## 0a. Run verification commands through `tools/quiet.sh`

Use it for every build, test, lint, format and type check. It prints one result line, plus the last 40 log lines on failure.

```bash
tools/quiet.sh npx nx build frontend
```

- Spell it exactly `tools/quiet.sh`: no `./`, no absolute path, no hand-written redirect suffix. `.claude/settings.json` matches that prefix for permissions and for the commands that must run outside the sandbox.
- A command added to `sandbox.excludedCommands` needs a second entry with the `tools/quiet.sh ` prefix.
- Never paste a passing log into a response. This applies to subagents too.

## 0b. Git and shared-worktree safety

- **Other sessions may be editing this worktree.** Never `git stash`. Leave changes you did not make alone. Commit with explicit paths: `git commit -- <paths>`.
- **Commit or push only when asked.** Work on a branch and merge to `main` by pull request.
- **A merge to `main` publishes nothing.** A release does: `gh workflow run deploy.yml --ref main`, or "Run workflow" under Actions → Deploy. It runs every test, then the migrations, and publishes everything merged since the last release. Add `-f publish=website` (or `'front end'`, `'back end'`, `'front end and back end'`) to publish only that. Start one only when asked. Exception: a merge that changes the monitoring files (`infra/uptime-edge/`, `infra/azure/*monitoring*`) publishes those at once.
- **The repository is public.** Never commit secrets, personal details or descriptions of unfixed security holes.

---

## 1. Repository

| Path                 | Purpose                                                                      |
| -------------------- | ---------------------------------------------------------------------------- |
| `apps/frontend/`     | Angular SPA (the desktop CRM)                                                |
| `apps/companion/`    | Mobile volunteer app; REST only, no tRPC                                     |
| `apps/backend/`      | Fastify + tRPC + Kysely on Postgres                                          |
| `apps/website/`      | Marketing site and public help (`pplcrm.com`)                                |
| `apps/frontend-e2e/` | Playwright tests                                                             |
| `libs/common/`       | Shared types, DB definitions, Zod schemas, help articles                     |
| `libs/uxcommon/`     | Shared UI controls and the DaisyUI theme (`src/styles/themes.css`)           |
| `infra/`             | Azure Bicep files and three Cloudflare Workers (Nx project `edge-workers`)   |
| `tools/`             | Lint rules, Claude Code hooks, deploy checks, operations scripts, Zapier app |

- **Use npm, and run tasks through Nx:** `npx nx <target> <project>`. Check `--help` instead of guessing flags. To scaffold, use an Nx generator and preview it with `--dry-run`.
- **Import across packages by alias, never by relative path:** `@common`, `@uxcommon/*`, `@icons/*`, `@experiences/*`, `@frontend/*`. The full list is in `tsconfig.base.json`.
- **Directory listings:** `apps/{backend,frontend,libs}/STRUCTURE.md`. They are generated, so never edit them by hand. Refresh with `npm run context:all`.

---

## 2. TypeScript

**ESLint reports these.** Fix them; do not suppress them. If a disable comment is unavoidable, explain why inline.

- No `any`. Use `unknown` and narrow it with a type guard or Zod. The accepted exceptions are in `pplcrm-any-exceptions`.
- No `@ts-ignore` or `@ts-expect-error`. Correct a wrong third-party type in a `.d.ts` file.
- No floating promises: `await`, `.catch()`, or `void` when fire-and-forget is intended.
- No boxed types (`Object`, `Function`, `String`), unused variables or imports. Use `const` unless you reassign.
- No non-null `!` (a warning only), unless a check at that point proves the value exists; say so in a comment.

**ESLint does not check these.** Follow them yourself.

- No `as T` when a type guard would do.
- Explicit return types on exported and public functions.
- Model state as a discriminated union, not a set of optional properties. End a `switch` over one with a `default` that assigns to `never`.
- `null` means intentional absence in data (DB, API, Zod). `undefined` means absence in code. Check for both with `value == null`. Apply this to code you touch; do not sweep old code.
- No `async` without `await`. Prefer `await` to `.then()` chains.
- Name constants instead of repeating magic numbers or strings.

---

## 3. Backend

Read `pplcrm-trpc-backend` before adding or changing an endpoint.

- **tRPC for internal endpoints.** Use Fastify REST only for webhooks, file transfer, public or companion endpoints, or where REST is required. Validate every input with Zod.
- **Errors:** in `modules/` and `jobs/`, throw the `AppError` subclasses from `errors/app-errors.ts` (`NotFoundError`, `ForbiddenError`, …). Lint rejects new raw `TRPCError`s there. Never send a database error or stack trace to the client.
- **`UnauthorizedError` (401) means "not signed in" only**, because the client signs the user out when it receives one. Every role, permission or ownership refusal is `ForbiddenError` (403).
- **Tenant scoping:** every `selectFrom`, `updateTable` and `deleteFrom` needs `.where('tenant_id', ...)`. Without it, one tenant can see another's data. The lint rule misses some query shapes; see `pplcrm-tenant-safety`.
- **Kysely:** type payloads with `Insertable<T>` and `Updateable<T>`. Use `.returning()` only for data you need. Put multi-table writes in one transaction.
- **Background jobs:** queue slow work (email, syncs, file cleanup) by inserting into `background_jobs` inside the transaction that causes it.

---

## 4. Frontend

Read `pplcrm-angular-components` for component code and `pplcrm-design-principles` for any UI.

**Code**

- Use signals for state, inputs, outputs and queries. Use RxJS only where Angular requires it or for real event streams.
- Use `inject()` in fields, not constructor injection. Use `@if`, `@for` and `@switch`, not the `*ng` directives.
- Forms use `form()` from `@angular/forms/signals` with `[formField]`, not `ReactiveFormsModule` or `ngModel`.
- Wrap async tRPC calls in `createLoadingGate()`: `using _ = this._loading.begin();`. Guard the first load with `@if (!detail())`, and disable buttons with `loading()`.
- Icons: `<pc-icon name="..." [size]="4">`. Sizes are whole numbers; do not size icons with CSS.
- Tailwind v4 is configured in CSS (`@theme`); there is no `tailwind.config.js`. Use DaisyUI v5 semantic classes (`bg-primary`), not custom colours.

**Behaviour**

- Every view that modifies a record includes `<pc-record-activities [entity]="..." [entityId]="...">`. `entity` is the table name, not the route.
- Use `AlertService` toasts for feedback and `ConfirmDialogService` for confirmation. Never use browser dialogs or custom banners.
- Show errors with `getUserErrorMessage(err, '<what failed>')`, never `err.message`.

**Keep in sync, in the same change**

- **Help Center:** when you add or materially change something the user sees or does, update the article in `libs/common/src/lib/help/articles/`. Then run `npx nx run common:generate-help-index` and `npx nx test common`. Re-read the text yourself; the tests check links, not accuracy. CRM code links with `pcHelpLink` or `helpUrl()` and must not import `@common/help`.
- **Website claims:** the site states exact prices, limits, retention periods, cookies, subprocessors and security details. If you change one, update the site and the affected legal document's `updated:` date. `pplcrm-website-claims` maps each claim to its code.
- **Public copy:** follow [apps/website/AGENTS.md](apps/website/AGENTS.md).

---

## 5. Database migrations

Read `pplcrm-migrations` first.

- Put every schema change in a new `apps/backend/src/app/_migrations/YYYY-MM-DD-description.ts`. Its name must sort after every migration on `main`.
- Never edit, rename or delete an applied migration. Treat every migration on `main` as applied.
- `schema.sql` is the 2026-08-20 baseline, **not** the current schema. Read the later migrations too. Regenerate it only when the owner asks for a re-squash.

---

## 6. Tests and checks

**Tests:** follow [docs/TESTING.md](docs/TESTING.md). A bug fix needs a regression test that fails on the old code. A new or changed business rule needs tests on both sides of its limit. New procedures, REST routes, tables and jobs have their own required tests, listed there. Backend specs share one Postgres database, so never run two backend test runs at once.

**Before committing**, run these on what you changed, each through `tools/quiet.sh`:

```bash
npx prettier --write <changed-files>
npx eslint -c eslint.config.cjs <changed-ts-and-html-files> --report-unused-disable-directives-severity=off
npx nx lint <project>
npx nx test <project>
npx nx build <project>    # backend, frontend, companion, website
```

- Run both lint commands. For `frontend`, `companion` and `uxcommon`, `nx lint` does not check promises, `any` or raw error text; only the root-config `eslint` command does. The tenant-scoping rule runs only in `nx lint backend`. Details: `pplcrm-quality-gate`.
- After changing `libs/`, also test and build the apps that use it.
- Before pushing, run `npx prettier --check .`, as CI does. Do not run `prettier --write .`: it can rewrite another session's files.
- A pull request runs the tests and builds that its files can break (`tools/deploy/changed-parts.mjs`); a release runs all of them, and the Playwright suite. A release of only the website runs only the website's.
