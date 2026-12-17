# REVIEW11 — Test engineering, coverage and regression audit

Date: 2026-12-17. Scope: the unit, integration and end-to-end test suites of the frontend,
companion app, shared libraries and backend. Starting commit `67af2f40`; the working tree was at
`51edf4f5` when the final runs were made. Nothing in this audit is committed, pushed or deployed,
and no production source file was modified.

Related documents: `REVIEW8.md` (frontend defects), `REVIEW9.md` (backend defects), `REVIEW10.md`
(independent verification of both). Defect IDs such as PAY-1 or ARCH-1 come from those documents.
IDs beginning `T11-` (test findings) and `D-` (application defects found here) are new. The ongoing
policy that follows from this audit is in `docs/TESTING.md`.

---

## 1. Executive summary

**What was true at the start.** All 5,194 tests passed locally, but the suites did not protect
several of the highest-risk behaviours:

- No test loaded the real root tRPC router, so nothing checked that 106 admin-only procedures were
  actually admin-only. Twelve module routers were never imported by any test.
- Every billing test replaced Stripe's signature check with `JSON.parse`. A broken or missing
  signature check would not have failed any test. The donations webhook route had no test at all.
- The assembled Fastify server (plugin order, error handler, CORS, security headers, token
  verification wired to the permission middleware) was never started by a test.
- The restriction of a non-admin user to one campaign had no test against real data.
- 15 of 57 significant past bug fixes had no regression test.
- None of the confirmed, still-open defects from REVIEW8/9/10 existed as an executable test.
- The backend coverage thresholds were 20+ points below the real figures, were not enforced, and
  the percentage ignored every file that no test imported (35 files, 2,757 lines).
- CI had failed on the two previous deploys for reasons unrelated to behaviour (formatter upgrade;
  two coverage figures 0.19 and 0.62 points under their gates). Another session fixed that in `51edf4f5` during
  this audit.

**What was done.** 51 spec files added, 30 strengthened, 2 deleted, plus test configuration and CI
changes (section 4 lists every file group). The result is 5,740 tests, all passing, in about the
same wall time. The additions concentrate on permission, money, mail, isolation and HTTP behaviour.

**What the new tests found.** Ten application defects that the three earlier reviews did not list
(section 9.1). The most serious: a user restricted to one campaign can delete another campaign's
list, and can read every campaign's lists and web forms. All ten are recorded as tests that
currently document the wrong behaviour; none was fixed, as instructed.

**What remains weakest.** End-to-end coverage is unchanged (one real journey). Four backend spec
files take 14–26 s each. Backend coverage is still not enforced in CI. 108 backend spec files clean
up their own database rows by hand. Section 10 lists what was not inspected.

**Evidence level.** Every count, coverage figure and pass/fail result in this report comes from
runs I made myself after all agents had finished. Where a statement rests only on a subagent's
report, it says so.

---

## 2. Scorecard

Scores are my judgement on a 0–10 scale; they are not computed.

| #   | Category                     | Before | After | Main reason for the change                                                                     |
| --- | ---------------------------- | ------ | ----- | ---------------------------------------------------------------------------------------------- |
| 1   | Backend test quality         | 6.5    | 7.5   | 28 validation tests no longer pass on any error; weak assertions replaced in 5 files           |
| 2   | Frontend test quality        | 5.5    | 6.5   | Session, 403, guard and polling behaviour tested; 38 real sleeps removed                       |
| 3   | Database integration testing | 7.0    | 7.5   | Query-count budgets, concurrent claim and rate-limit tests; isolation style unchanged          |
| 4   | API testing                  | 4.0    | 7.0   | Assembled server, both Stripe webhook routes and both public event routes now tested over HTTP |
| 5   | Security testing             | 5.5    | 8.0   | 530-procedure permission matrix; campaign isolation; owner protection; code expiry and replay  |
| 6   | Regression protection        | 5.5    | 7.5   | 6 past fixes and 20 open defects now have executable tests                                     |
| 7   | End-to-end testing           | 3.0    | 3.0   | Not changed; could not be run safely in this environment                                       |
| 8   | Meaningful coverage          | 6.0    | 7.0   | Backend files with zero covered lines (20+ lines): 13 → 2                                      |
| 9   | Maintainability              | 6.0    | 6.5   | Policy guide; known-defect convention; some mock-only tests consolidated                       |
| 10  | Reliability                  | 6.5    | 7.5   | Timing-margin and date-dependent tests made deterministic; 3 full backend runs green           |
| 11  | Execution efficiency         | 7.0    | 7.0   | Wall time about the same; slow-file refactors recommended, not done                            |
| 12  | CI/CD efficiency             | 6.0    | 6.5   | Job time limits; companion coverage gate. Unverified on a CI runner                            |
| 13  | Overall confidence           | 5.5    | 7.0   |                                                                                                |

---

## 3. Before and after

All figures measured locally on one developer machine. "Before" is commit `67af2f40`.

### 3.1 Tests

| Project   | Spec files    | Tests             | Passed | Failed | Skipped | Wall time (first test start to last end) |
| --------- | ------------- | ----------------- | ------ | ------ | ------- | ---------------------------------------- |
| backend   | 215 → 244     | 2,436 → 2,658     | all    | 0 → 0  | 0 → 0   | 42.6 s → 43.4 s                          |
| frontend  | 158 → 168     | 1,801 → 1,861     | all    | 0 → 0  | 0 → 0   | 19.2 s → 13.5 s                          |
| common    | 29 → 36       | 478 → 707         | all    | 0 → 0  | 0 → 0   | 0.6 s → 0.7 s                            |
| uxcommon  | 34 → 35       | 289 → 310         | all    | 0 → 0  | 0 → 0   | 3.1 s → 2.0 s                            |
| companion | 9 → 12        | 185 → 199         | all    | 0 → 0  | 0 → 0   | 1.6 s → 1.4 s                            |
| website   | 1 → 1         | 5 → 5             | all    | 0      | 0       | 1.2 s → 0.9 s                            |
| **Total** | **446 → 496** | **5,194 → 5,740** |        |        |         |                                          |

Read the test counts with these three facts:

- 54 of the new tests are **expected-failure tests** (`it.fails`): backend 22, frontend 27,
  companion 2, common 3. They report as passed while the defect they describe exists.
- 229 of the new `common` tests are rows of table-driven schema boundary specs in 7 files.
- Tests removed or merged: 6 (two deleted files), 2 (navbar), 7 (grid toolbar 14 → 7), 4 bare
  "should create" tests in `uxcommon` replaced by behaviour tests. One of the 35 `uxcommon` files
  and about 2 of its tests were added by another session in `51edf4f5`, not by this audit.

Reliability: the full backend suite was run three times after all changes (twice under coverage):
2,658 of 2,658 passed each time. Durations were 43.4 s, 48.0 s and 106.5 s; the last ran while the
machine was under other load, and I did not investigate it further. The other projects were run
once or twice each in full.

### 3.2 Coverage

| Project                   | Lines         | Statements    | Functions     | Branches      | CI gate (S / B / F / L)                                  |
| ------------------------- | ------------- | ------------- | ------------- | ------------- | -------------------------------------------------------- |
| backend, all source files | 70.41 → 72.60 | 68.54 → 70.63 | 70.45 → 72.25 | 56.71 → 58.46 | was 45/32/54/46, now 68/56/70/70; **not enforced in CI** |
| frontend                  | 59.86 → 60.76 | 57.93 → 58.76 | 54.47 → 54.91 | 43.17 → 43.73 | 55/38/54/55                                              |
| common                    | 95.72 → 96.05 | 95.15 → 95.50 | 92.88 → 93.08 | 90.02 → 90.50 | 95/88/91/95                                              |
| uxcommon                  | 71.75 → 72.14 | 70.81 → 71.20 | 75.38 → 76.92 | 58.92 → 58.92 | 71/58/76/71                                              |
| companion                 | 77.46 → 78.68 | 75.58 → 76.48 | 77.55 → 78.30 | 63.76 → 65.38 | none → 74/63/76/76                                       |
| website                   | not measured  |               |               |               | none                                                     |

Notes:

- Frontend, common, uxcommon and companion count only files that some spec imports, so their
  percentages overstate. Backend now counts every source file (`apps/backend/vite.config.ts`).
- The backend "before" figure uses the same all-files method, so the two are comparable. The
  figure the old configuration reported, counting loaded files only, was 72.5% lines.
- Backend source files of 20+ lines with zero covered lines: 13 → 2 (`shutdown.ts`,
  `app/migrations/run-migrations.ts`).
- Margins that remain thin: uxcommon statements 0.20 points above its gate, frontend functions
  0.91. A small unrelated change can fail CI on either, as happened on the two deploys before this
  audit.

### 3.3 Slowest backend spec files (unchanged by this audit)

| File                                    | Time   | Tests |
| --------------------------------------- | ------ | ----- |
| `modules/auth/controller.spec.ts`       | 26.0 s | 22    |
| `modules/demo/demo-seed.spec.ts`        | 25.5 s | 36    |
| `modules/canvassing/controller.spec.ts` | 22.9 s | 55    |
| `modules/auth/trpc.router.spec.ts`      | 14.3 s | 19    |

Files run in parallel, so these set the floor for the suite's wall time. The slowest file added by
this audit takes 5.1 s (`events-public.route.spec.ts`).

### 3.4 CI

| Measure                                      | Value            | Source                            |
| -------------------------------------------- | ---------------- | --------------------------------- |
| `verify / lint`                              | 1 min 39 s       | GitHub Actions run for `51edf4f5` |
| `verify / build`                             | 1 min 43 s       | same                              |
| `verify / e2e`                               | 3 min 6 s        | same                              |
| `verify / test`                              | 5 min 47 s       | same                              |
| Effect of this audit's changes on CI time    | **not measured** | nothing was pushed                |
| CI resource use (runner minutes, cache size) | **not measured** |                                   |

The two deploys before `51edf4f5` failed in `verify / lint` (29 files not formatted for the
upgraded Prettier) and `verify / test` (uxcommon function coverage 75.38% against a 76% gate). Both
were fixed by another session's commit, not by this audit.

---

## 4. What changed in the repository

Nothing is committed. `git status` shows 30 modified spec files, 51 new spec files, 2 deleted spec
files, and these non-spec files:

| File                                                   | Change                                                                                                                                 |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/backend/vite.config.ts`                          | Coverage now counts every source file; thresholds raised from 45/32/54/46 to 68/56/70/70; stale comment corrected                      |
| `apps/companion/vite.config.ts`                        | Coverage thresholds added (74/63/76/76)                                                                                                |
| `.github/workflows/verify.yml`                         | `companion` moved into the step that runs with `--coverage`; `timeout-minutes` on all four jobs; comment on backend coverage corrected |
| `project.json`                                         | Root `test` target now also runs `website:test`                                                                                        |
| `apps/backend/src/app/lib/test-utils/query-counter.ts` | New test helper that counts SQL statements issued by a block of code                                                                   |
| `docs/TESTING.md`, `README.md`                         | Testing policy guide and a link to it                                                                                                  |
| `apps/backend/STRUCTURE.md`                            | Regenerated directory listing (automatic)                                                                                              |

The CI workflow edits have **not** been run on a CI runner. The risk I see is the companion
coverage gate measuring slightly differently on Linux; the thresholds sit about two points under
the local figures to allow for that.

---

## 5. Test findings

Severity is the risk of the gap, not of any defect it hides. "Verified" says how I know the new
test detects what it claims.

| ID     | Sev.   | Where                                                                                                                                                                 | Finding                                                                                                                                                                                                                             | Action taken                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Verified                                                                                                                                                               |
| ------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T11-01 | High   | `apps/backend/src/app/modules/trpc.ts` (root router)                                                                                                                  | No test imported the root router. The admin gate was tested at router level only for billing and one settings procedure; 12 routers were never loaded.                                                                              | New `modules/trpc.authz-matrix.spec.ts`: enumerates all 530 procedures, with explicit lists of 26 public and 106 admin-or-owner ones. Asserts unauthenticated → UNAUTHORIZED, viewer mutation → FORBIDDEN, non-admin on admin procedure → FORBIDDEN, deleted or expired session → UNAUTHORIZED, free-plan owner denied on every plan-gated procedure, and that the lists match the router's own middleware in both directions. Only denied calls are made, so nothing runs. | Agent removed one entry from each list and added a wrong one: the matching tests failed, naming the procedure. Full suite ×3 by me.                                    |
| T11-02 | High   | `modules/billing/**/*.spec.ts`; `modules/donations/routes/donations-webhook.route.ts`                                                                                 | Every billing spec stubbed `constructEvent` as `JSON.parse`; the donations webhook route had no spec.                                                                                                                               | New `billing-webhook.route.spec.ts` and `donations-webhook.route.spec.ts` (6 tests each) using the real Stripe verifier with a test secret: missing, wrong and tampered signatures refused with nothing stored; valid stored once; duplicate event id stored once; fails closed with no secret; unknown connected account acknowledged and ignored.                                                                                                                         | Agent inverted each key expectation; all failed. Full suite ×3 by me.                                                                                                  |
| T11-03 | High   | `apps/backend/src/app/lib/base.repo.ts:283-318`                                                                                                                       | The per-campaign restriction on non-admin users had no test against real rows; the existing cross-tenant spec used the owner role only.                                                                                             | New `lib/campaign-isolation-api.spec.ts` (24 tests): list, by-id read, update and delete for newsletters, lists, web forms, donations and canvassing turfs, with a control per entity.                                                                                                                                                                                                                                                                                      | Found D-01, D-02, D-03 and reproduced GEO-3. I confirmed D-01 and D-02 by reading the code.                                                                            |
| T11-04 | High   | `apps/backend/src/fastify.server.ts`, `context.ts`, `plugins/jsend-error-handler.plugin.ts`                                                                           | The assembled server was never started by a test.                                                                                                                                                                                   | New `fastify.server.spec.ts` (16 tests): health, 401 with no or bad token, 200 with a real token and session, expired token, 403 (not 401) for a viewer mutation, malformed JSON → 400, CORS allow and deny, security headers.                                                                                                                                                                                                                                              | Found D-04, D-05. Agent inversions failed as expected. I confirmed D-04 by reading the error handler.                                                                  |
| T11-05 | High   | git history                                                                                                                                                           | 15 of 57 significant past fixes had no regression test.                                                                                                                                                                             | Six added (section 7).                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Agent inverted one expectation per file: 6 of 6 failed. Not verified by reverting the production fix.                                                                  |
| T11-06 | High   | REVIEW8/9/10                                                                                                                                                          | No confirmed open defect existed as an executable test.                                                                                                                                                                             | 20 open defects now have expected-failure tests with passing controls (section 9.2).                                                                                                                                                                                                                                                                                                                                                                                        | Each was first run as a normal test and failed on its final assertion (agent-reported messages, quoted in section 9.2). I verified one end to end by mutation (UXC-1). |
| T11-07 | Medium | 11 backend `trpc.router.spec.ts` files                                                                                                                                | 28 validation tests used a bare `rejects.toThrow()`, which passes on any error.                                                                                                                                                     | Each now asserts `code: 'BAD_REQUEST'` and that the controller was not called. Two more bare throws now assert the message.                                                                                                                                                                                                                                                                                                                                                 | All 28 were in fact rejecting with BAD_REQUEST. Agent made three inputs valid: those tests failed.                                                                     |
| T11-08 | Medium | `workflows/controller.spec.ts`, `newsletters/controller.spec.ts`, `tasks/controller.spec.ts`, `persons/trpc.router.spec.ts`, `lib/jobs/handlers/ops.handlers.spec.ts` | Assertions such as `toBeDefined()` or "a mock was called".                                                                                                                                                                          | Replaced or supplemented with the written row, the exact call arguments, or the mail recipient and subject. No test or assertion removed.                                                                                                                                                                                                                                                                                                                                   | Full suite ×3. Not individually mutation-checked.                                                                                                                      |
| T11-09 | Medium | 5 frontend specs and `libs/uxcommon/.../autocomplete.spec.ts`                                                                                                         | 38 real `setTimeout` sleeps; three left 10–20 ms of margin over the timer under test.                                                                                                                                               | All replaced by fake timers, awaited calls or `vi.waitFor`. Assertion counts unchanged or higher.                                                                                                                                                                                                                                                                                                                                                                           | Each file run 5 times by the agent; full frontend and uxcommon runs by me.                                                                                             |
| T11-10 | Medium | `lib/gis/geocode-queue.spec.ts`, `lib/jobs/handlers/workflows.handlers.spec.ts`                                                                                       | Expectations computed from the real current date.                                                                                                                                                                                   | Clock pinned (`Date` only).                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Full suite ×3.                                                                                                                                                         |
| T11-11 | Medium | `apps/backend/vite.config.ts`                                                                                                                                         | Thresholds 20+ points stale; the comment said the suite could not run under coverage, which is no longer true locally; unloaded files were invisible.                                                                               | Config corrected (section 4).                                                                                                                                                                                                                                                                                                                                                                                                                                               | Full suite under coverage ×2, default timeouts, exit 0. **Not tried on CI.**                                                                                           |
| T11-12 | Medium | `apps/companion/vite.config.ts`                                                                                                                                       | No coverage gate.                                                                                                                                                                                                                   | Gate added and wired into CI.                                                                                                                                                                                                                                                                                                                                                                                                                                               | Local run passes the gate. Not tried on CI.                                                                                                                            |
| T11-13 | Low    | `project.json`, `nx.json`                                                                                                                                             | Root `nx test` did not run the website tests. `nx.json` holds a second, different list that Nx never applies.                                                                                                                       | `website:test` added to `project.json`. `nx.json` left alone.                                                                                                                                                                                                                                                                                                                                                                                                               | Read the resolved target with `nx show project`.                                                                                                                       |
| T11-14 | Low    | `.github/workflows/verify.yml`                                                                                                                                        | No job had a time limit, so a hung step would bill up to six hours.                                                                                                                                                                 | Limits of 15, 25, 20 and 30 minutes.                                                                                                                                                                                                                                                                                                                                                                                                                                        | Not run on CI.                                                                                                                                                         |
| T11-15 | Medium | `libs/common/src/lib/schemas/`                                                                                                                                        | 23 of 30 schema files had no spec.                                                                                                                                                                                                  | Six table-driven boundary specs (donations, auth, companion access, join codes, deliveries, donation receipts) and `lib/auth.spec.ts` for the role helpers and sign-up rules.                                                                                                                                                                                                                                                                                               | Found D-07, D-08, D-09. Two mutations by me detected (fractional cents accepted; role helper failing open).                                                            |
| T11-16 | Medium | `apps/frontend/src/app/auth/`, `services/`                                                                                                                            | No frontend spec contained `FORBIDDEN`; the route guard had 2 of 5 branches tested; 1 of 17 polling loops had a behavioural test.                                                                                                   | New specs for 403 handling (2 files), guard branches and order, and polling in the list view, cancel-deletion page and navbar.                                                                                                                                                                                                                                                                                                                                              | Six mutations by me, all detected (section 12.4).                                                                                                                      |
| T11-17 | Medium | `modules/persons` `attachTagToMany`                                                                                                                                   | Tagging N people issues 4 + 2N queries (14 for 5, 104 for 50): about 4,000 at the 2,000-id cap.                                                                                                                                     | `lib/query-budgets.spec.ts` asserts one bulk INSERT and a ceiling of 2 queries per person, so it cannot get worse unnoticed. Recorded as D-10.                                                                                                                                                                                                                                                                                                                              | Measured by the agent; assertion added by me; full suite ×3.                                                                                                           |
| T11-18 | Low    | several                                                                                                                                                               | Tests with no value.                                                                                                                                                                                                                | Removed or merged (section 8).                                                                                                                                                                                                                                                                                                                                                                                                                                              | I read both deleted files in the last commit before accepting the deletion.                                                                                            |
| T11-19 | Medium | the four files in 3.3                                                                                                                                                 | They call the real sign-up (password hashing plus demo seed) or reseed per test.                                                                                                                                                    | **Not changed.** Recommendation: seed users by direct insert and seed demo data once per file. An earlier estimate of 30–45 s saved in summed file time is unmeasured.                                                                                                                                                                                                                                                                                                      | —                                                                                                                                                                      |
| T11-20 | Medium | backend specs                                                                                                                                                         | 108 of 127 database-writing specs clean up rows by hand; 17 use the rollback helper. A killed run leaves rows; the next run truncates them.                                                                                         | **Not changed.** Convert when a file is next edited.                                                                                                                                                                                                                                                                                                                                                                                                                        | —                                                                                                                                                                      |
| T11-21 | Low    | `apps/frontend/src/app/services/api/search-service.spec.ts`                                                                                                           | The debounce tests could not observe the delay: Angular's `debounced()` resolves the first value immediately when it changes before its effects have run, which is the state of a freshly created service. Not a production defect. | Two tests added that flush effects first and then prove the 300 ms delay.                                                                                                                                                                                                                                                                                                                                                                                                   | Mutation by me (300 → 10 ms): both failed.                                                                                                                             |
| T11-22 | Medium | `apps/frontend-e2e/`                                                                                                                                                  | One real journey; 7 of 12 sign-in cases repeat a component spec against a stubbed backend; one selector is a CSS class.                                                                                                             | **Not changed** (not run here). Suggested journeys: silent token renewal then sign-in to a second workspace; public form submission appearing in People; create, edit, reload plus a viewer's permission message; companion offline knock sync.                                                                                                                                                                                                                             | —                                                                                                                                                                      |
| T11-23 | Low    | `apps/frontend/jest.config.spec.ts`, `nx.json`                                                                                                                        | A spec at the project root that the Vitest include pattern never picks up; Jest config files nothing runs.                                                                                                                          | Not changed. Delete when convenient.                                                                                                                                                                                                                                                                                                                                                                                                                                        | Agent-reported.                                                                                                                                                        |

---

## 6. Critical-functionality coverage matrix

"Real DB" means a backend spec against Postgres. ● covered, ◐ partly, ○ not covered. Arrows show a
change made by this audit.

| Area                                            | Unit / schema | Real DB | HTTP / permission | Frontend | End-to-end | Notes                                                                   |
| ----------------------------------------------- | ------------- | ------- | ----------------- | -------- | ---------- | ----------------------------------------------------------------------- |
| Sign-in, sessions, token renewal                | ●             | ●       | ○ → ●             | ◐ → ●    | ◐          | Suspended-workspace password refusal now tested; passkey path is AUTH-6 |
| Two-factor and reset codes                      | ◐             | ◐ → ●   | ○                 | ◐        | ○          | Expiry, replay, attempt limit, session revocation added                 |
| Role permissions (owner, admin, editor, viewer) | ○ → ●         | ◐       | ◐ → ●             | ◐        | ○          | 530-procedure matrix                                                    |
| Tenant isolation                                | ● (lint rule) | ●       | ●                 | n/a      | ○          | Existing 702-line spec; owner role only                                 |
| Campaign isolation                              | ○             | ○ → ●   | ◐                 | ○        | ○          | Three new defects found                                                 |
| Plan gating                                     | ●             | ●       | ◐ → ●             | ◐        | ○          | Free-plan owner denied on every gated procedure                         |
| Billing webhooks                                | ◐             | ●       | ○ → ●             | n/a      | ○          | Real signature check now tested                                         |
| Donations (Stripe Connect)                      | ◐             | ◐       | ○ → ●             | ◐        | ○          | PAY-1, PAY-2 open                                                       |
| Receipts and year-end statements                | ●             | ●       | ◐                 | ◐        | ○          | Rerun regression added; PAY-3 open                                      |
| Newsletter sending and guards                   | ●             | ●       | ◐                 | ◐        | ○          | JOB-1 and MAIL-3 open                                                   |
| Background jobs                                 | ●             | ●       | n/a               | n/a      | ○          | Row state and concurrent claim added; JOB-5 not tested                  |
| Rate limits and SMS ceilings                    | ○ → ●         | ○ → ●   | ◐                 | n/a      | ○          | Durable limiter had no spec before                                      |
| Bulk operations and caps                        | ◐             | ◐ → ●   | ◐                 | ○        | ○          | Persons router only                                                     |
| Public forms and event pages                    | ●             | ●       | ◐ → ●             | ◐        | ○          | Internal fields asserted absent from responses                          |
| Imports and exports                             | ●             | ●       | ◐                 | ●        | ○          | CSV formula guard missing in one export (D-06)                          |
| Mailbox sync (Google, Microsoft)                | ◐             | ◐       | ○                 | ◐        | ○          | MAIL-1 open                                                             |
| Canvassing and companion sync                   | ●             | ●       | ◐                 | ◐ → ●    | ○          | CMP-1, CMP-2 open; retry keeps the same operation id                    |
| Data grid                                       | n/a           | n/a     | n/a               | ◐        | ○          | 2 of 7 controllers and 4 of 13 services have specs                      |
| Retention pruning                               | ○             | ◐ → ●   | n/a               | n/a      | ○          | All seven previously untested tables                                    |
| Migrations from an empty database               | n/a           | ● (CI)  | n/a               | n/a      | n/a        | Types-versus-schema match not tested                                    |
| Edge workers (`infra/`)                         | ○             | n/a     | ○                 | n/a      | ○          | No specs; past fix `b86c1a57` unprotected                               |

---

## 7. Regression test register

Past production fixes that had no test and now do. Paths are under `apps/backend/src/app/`. The
production lines are those the agent identified as the fix; I did not revert them to confirm.

| Fix commit | What broke                                                                          | New spec                                                         | Tests | Production lines protected                                  |
| ---------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ----- | ----------------------------------------------------------- |
| `49350f7a` | A pledge was marked cancelled even when Stripe refused or no account was connected  | `modules/donations/pledge-cancel.regression.spec.ts`             | 4     | `modules/donations/controller.ts:409-434`                   |
| `dd6efa48` | Re-running year-end statements issued second receipts and mails                     | `lib/jobs/handlers/receipts.year-end-rerun.regression.spec.ts`   | 2     | `modules/donations/repositories/receipts.repo.ts:18,451`    |
| `14232470` | Merging people or households left activity rows pointing at the deleted record      | `modules/persons/repositories/merge-activity.regression.spec.ts` | 2     | `persons.repo.ts:1595-1606`, `households.repo.ts:1205-1214` |
| `34479e7d` | Renaming or merging a tag did not update smart-list rules that named it             | `modules/tags/tag-rename-list-rules.regression.spec.ts`          | 2     | `modules/tags/repositories/tags.repo.ts:647,661`            |
| `00523648` | Any subscription update re-sent the "welcome to plan" mail and cleared usage alerts | `modules/billing/subscription-updated-notify.regression.spec.ts` | 3     | `modules/billing/controller.ts:974-976,1344`                |
| `4d610886` | An unrecognised Stripe price was treated as the free plan and seats were clamped    | `modules/billing/unrecognised-price.regression.spec.ts`          | 5     | `modules/billing/controller.ts:722,923`                     |

Still without a regression test: `b86c1a57` (form-domain edge worker accepted a `?t=` tenant
override; `infra/` has no specs), `68ce27bc` (team edit dropped members), `327ef4ab`, `d228f580`,
`5343e4a1`, `d1ef31e2`, `3c2a0134`, and `c6d82b56` (its date test depends on the host time zone).
`a27a588c` (donation procedures made admin-only) is now pinned by the permission matrix. These
identifications come from a title-and-grep survey by a subagent, not from reading each diff.

---

## 8. Test removal and consolidation register

| File                                                                           | Before → after | What was removed                                                                                                             | Why                                                        | Still covered by                                                                                |
| ------------------------------------------------------------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `apps/frontend/src/environments/environment.spec.ts`                           | 3 → deleted    | Assertions on constants of a test stub                                                                                       | Exercised no application code                              | Nothing needed                                                                                  |
| `apps/frontend/src/environments/environment.prod.spec.ts`                      | 3 → deleted    | Same                                                                                                                         | Same                                                       | Nothing needed                                                                                  |
| `apps/frontend/src/app/layout/navbar/navbar.spec.ts`                           | 29 → 27        | Two tests asserting a value the spec's own mock was set to return                                                            | Tautologies                                                | —                                                                                               |
| `apps/frontend/src/app/shared/components/datagrid/ui/datagrid-toolbar.spec.ts` | 14 → 7         | Twelve tests that only checked a mock was called, never rendering the toolbar; four covered methods the template never calls | Mock-only                                                  | Seven tests that render the toolbar and click real buttons; mapping table in the agent's report |
| `libs/uxcommon` toggle, swap, profile-card, detail-item specs                  | 20 → 39        | Four bare "should create" tests                                                                                              | No behaviour                                               | Replaced by click, emit, disabled and rendering tests                                           |
| `libs/common/.../donations.record-donation.schema.spec.ts`                     | —              | One expected-failure test asserting a maximum gift size                                                                      | No such limit has been decided; I removed it (section 9.4) | —                                                                                               |

Coverage gates were re-run after these removals and pass.

Candidates left in place: 32 "should create" tests in the frontend; about 12 backend router tests
that only check the controller was called; about 16 repeated non-numeric-id validation tests;
`pc-date.pipe.spec.ts` and `standard-forms-service.spec.ts`, reported to cover unused source; seven
sign-in end-to-end cases that repeat `signin-page.spec.ts`.

---

## 9. Application defects

No production code was changed. Each tested defect is an `it.fails` test with a `KNOWN DEFECT` or
`NEW FINDING` comment and a passing control in the same file. `grep -rn "KNOWN DEFECT\|NEW FINDING"
apps libs` lists them. When a defect is fixed its test starts failing; change `it.fails` to `it`.

### 9.1 Found by this audit

| ID   | Sev.          | Defect                                                                                                                                                   | Location                                                                                                                                                                                | Reproduction (test)                                                                   | Proposed fix                                                                                                                |
| ---- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| D-01 | High          | A user restricted to one campaign can list every campaign's lists                                                                                        | `apps/backend/src/app/modules/lists/repositories/lists.repo.ts:37` — filters by campaign only when the request supplies `campaignId`                                                    | `lib/campaign-isolation-api.spec.ts`, lists row; observed "expected true to be false" | Use the repository's `campaignScope(options)`, which applies the caller's restriction first, as `base.repo.ts:301-306` does |
| D-02 | High          | The same user can delete another campaign's list and its memberships                                                                                     | `apps/backend/src/app/modules/lists/controller.ts:816-830,837-868` — deletes by tenant and id only                                                                                      | Same file; the list row was gone after the call                                       | Apply the caller's campaign restriction in `assertDeletable` or in the delete statement and answer NOT_FOUND                |
| D-03 | Medium        | The same user can list every campaign's web forms                                                                                                        | `WebFormsRepo.getAllWithCounts`, same pattern as D-01                                                                                                                                   | Same file, web forms row                                                              | Same as D-01                                                                                                                |
| D-04 | Medium        | A request body over the 1 MiB limit is answered 500 and logged as an unhandled error, instead of 413                                                     | `apps/backend/src/app/plugins/jsend-error-handler.plugin.ts` — the final branch turns every error that is not an `AppError` or `TRPCError` into 500, including Fastify's own 4xx errors | `fastify.server.spec.ts`, "refuses a JSON body over the 1 MiB limit with 413"         | When the error carries a `statusCode` from 400 to 499, reply with that status and a fixed message                           |
| D-05 | Low           | An unknown REST path returns Fastify's default 404 body rather than the project's error shape. Nothing internal leaks                                    | `apps/backend/src/fastify.server.ts` — no `setNotFoundHandler`                                                                                                                          | `fastify.server.spec.ts`, "answers an unknown REST path in the jsend error shape"     | Register a not-found handler                                                                                                |
| D-06 | Medium        | The canvassing field-report CSV writes cells beginning with `=`, `+`, `-` or `@` unchanged, so a team or canvasser name can become a spreadsheet formula | `apps/backend/src/app/modules/canvassing/controller.ts`, `exportFieldReportCsv` (about line 1250) uses a local escape function                                                          | `modules/canvassing/field-report-csv.spec.ts`, four cases                             | Use the shared helper in `apps/backend/src/app/lib/csv.ts`, which already neutralises these                                 |
| D-07 | Low           | `SetDeliveryRequestStatusObj.ids` has no upper bound; the project's bulk cap is 2,000                                                                    | `libs/common/src/lib/schemas/deliveries.schema.ts`                                                                                                                                      | `deliveries.schema.spec.ts`                                                           | `.max(MAX_BULK_IDS)`                                                                                                        |
| D-08 | Low           | `ListReceiptsObj.offset` has no upper bound, unlike the shared row-offset schema                                                                         | `libs/common/src/lib/schemas/donation-receipts.schema.ts`                                                                                                                               | `donation-receipts.schema.spec.ts`                                                    | Use `rowOffsetSchema`                                                                                                       |
| D-09 | Low           | `campaign_id` on the invite and update-user schemas is any string of any length                                                                          | `libs/common/src/lib/schemas/auth.schema.ts`                                                                                                                                            | `auth.schema.spec.ts`                                                                 | Use the shared id schema                                                                                                    |
| D-10 | Medium (cost) | Tagging N people issues about 2N extra queries                                                                                                           | `PersonsService.attachTagToMany` and its per-person workflow and Zapier triggers                                                                                                        | `lib/query-budgets.spec.ts` (a ceiling, not an expected failure)                      | Batch the two per-person side effects                                                                                       |

Severity for D-01 to D-03 assumes campaign restriction is meant as a permission boundary, which the
comment at `base.repo.ts:291-314` states. All three stay inside one tenant.

### 9.2 Known from REVIEW8/9/10, now reproduced by a test

"Observed" is the assertion failure when the test was run as a normal test, as reported by the
agent that wrote it.

| ID     | Defect                                                                                                              | Spec (new)                                                                                 | Observed                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| PAY-1  | A Stripe invoice that arrives before its pledge is never recorded                                                   | `backend lib/jobs/webhook-worker.connect.invoices.spec.ts`                                 | `expected [] to have a length of 1`                        |
| PAY-2  | An invoice in Stripe's newer shape is not matched to its pledge                                                     | same                                                                                       | same                                                       |
| PAY-3  | A gift on 31 December evening (local) is excluded from that year's totals and statements                            | `backend modules/donations/receipts/year-boundary.spec.ts` (time zone pinned to UTC)       | `expected +0 to be 5000`                                   |
| MAIL-3 | A sent newsletter can be set back to draft                                                                          | `backend modules/newsletters/controller.status-guard.spec.ts`                              | `expected 'draft' to be 'sent'`                            |
| JOB-1  | Two overlapping send jobs mail every recipient twice                                                                | `backend lib/jobs/handlers/newsletter.handlers.double-send.spec.ts`                        | every recipient counted 2                                  |
| MAIL-1 | With two Microsoft accounts cached, the wrong account's refresh token is stored                                     | `backend modules/ms-sync/ms-oauth.service.multi-account.spec.ts`                           | token of account A stored for account B                    |
| GEO-3  | A campaign-restricted user can list, open and retire another campaign's turf                                        | `backend lib/campaign-isolation-api.spec.ts`                                               | turf returned; volunteer link `'revoked'`                  |
| AUTH-1 | An admin can change the owner's sign-in email or switch off the owner's two-factor flag                             | `backend modules/auth/controller.owner-protection.spec.ts`                                 | call resolved instead of rejecting                         |
| AUTH-6 | Passkey sign-in works for a suspended workspace                                                                     | same                                                                                       | a session was issued                                       |
| ARCH-1 | After sign-out, the next account in the same tab sees the previous account's inbox, folders, settings and campaigns | `frontend auth/auth-service.session-reset.spec.ts` (12 tests: 4 stores × 3 sign-out paths) | stores still held the old data                             |
| NET-5  | A list refresh that never finishes is polled forever                                                                | `frontend experiences/lists/ui/list-view.poll.spec.ts`                                     | `expected 400 to be less than or equal to 120`             |
| ADM-4  | The cancel-deletion page polls without limit and treats a network failure as a sign-out                             | `frontend auth/cancel-deletion-page/cancel-deletion-page.spec.ts`                          | token clear called; 720 requests in an hour                |
| COM-3  | Saving a workflow before its steps load, or after the load failed, saves an empty step list                         | `frontend experiences/workflows/ui/workflow-form.steps-guard.spec.ts`                      | `saveSteps('wf-1', [])` called                             |
| ADM-2  | An empty overdue-task drill-down re-requests on every change-detection pass                                         | `frontend experiences/summary/summary.sla-loop.spec.ts`                                    | `called 5 times`                                           |
| CRM-1  | The company People tab does not request `id`, so rows link to `/people`                                             | `frontend experiences/companies/ui/people-in-company.spec.ts`                              | `'/people'` instead of `'/people/p1'`                      |
| CRM-2  | The person page converts dollars to cents by multiplication                                                         | `frontend experiences/persons/ui/person-view.donation-cents.spec.ts`                       | `expected 1998.9999999999998 to be 1999`                   |
| FLD-2  | A date-only due date is shown one day early west of UTC                                                             | `frontend experiences/tasks/ui/task-view.due-date-timezone.spec.ts` (zone pinned)          | date text did not contain "Dec 31, 2026"                   |
| UXC-1  | A filter change during a grid load is dropped                                                                       | `frontend shared/components/datagrid/datagrid.refresh.spec.ts`                             | `expected ['donor'] to deeply equal ['donor','volunteer']` |
| CMP-1  | One invalid operation makes the server refuse a whole sync batch; valid ones are never sent                         | `companion canvass/canvass-store.batch-failure.spec.ts`                                    | valid operation id never sent                              |
| CMP-2  | A 404 on one turf blocks queued operations for other turfs                                                          | same                                                                                       | second turf's operation never sent                         |

Two corrections to the earlier reviews:

- **UXC-1 is narrower than described.** Sort and search changes are not dropped; those paths
  discard stale responses. Only tag, issue and advanced-filter changes are.
- **CRM-2 does not affect the record-donation dialog**, which rounds correctly; four passing
  tests now guard that. A third path, the mock-donation redirect at `person-view.ts:479`, has the
  same defect and is not tested.

JOB-1 is reproduced by a constructed interleaving (the second job starts inside the first job's
first mail call), not by two real concurrent workers.

### 9.3 Known, not tested here

| ID                                                              | Why no test                                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| GEO-9 (event capacity is checked, then written, without a lock) | Reproducing it needs a race; a timing-dependent test would be unreliable              |
| JOB-5 (no unique index on workflow enrollment)                  | Not written; a structural assertion on the index would be the right test              |
| PUB-2 (no per-destination SMS limit)                            | The feature does not exist; the existing per-code daily ceiling is now tested instead |
| AUTH-5, DB-5                                                    | Not attempted                                                                         |
| COM-1 (implicit form submit)                                    | jsdom cannot perform implicit submission; needs Playwright                            |

### 9.4 Observations without a test, and open questions

- `DonationsController.cancelPledge` finds the pledge by tenant and id only; the campaign
  restriction may not apply. Read by a subagent, not tested.
- **Open question — maximum gift size.** `RecordDonationObj.amountCents` accepts any positive safe
  integer. Whether a ceiling should exist is a product decision. `events` `price_cents` is the same.
- `Verify2FAObj.code` accepts any six characters, not only digits. `expires_at` on the join-code
  schemas is any string up to 40 characters.
- `UpdateAuthUserObj` accepts `verified` and `two_factor_enabled` from the client; the controller
  must restrict them (this is the surface behind AUTH-1).
- The list-view poll has no overlap guard, and a failed poll request stops polling with no message.
- A volunteer event marked private is hidden from the listing but served by direct link. Tested as
  current behaviour; confirm it is intended.
- Public RSVP and sign-up fields have no per-field length limit beyond the 1 MiB body limit.

---

## 10. Billing and cost regression protection

| Risk                                                                           | Protection now                                                              | New?       |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------- | ---------- |
| Forged or tampered Stripe webhook accepted                                     | Real signature verification on both webhook routes                          | New        |
| Same Stripe event processed twice                                              | Route-level (new) and worker-level (existing) duplicate tests               | Partly new |
| Webhook for an unknown connected account acted on                              | Acknowledged and ignored                                                    | New        |
| Plan downgraded or seats clamped by an unrecognised price                      | `unrecognised-price.regression.spec.ts`                                     | New        |
| Repeated plan-change mail, usage alerts reset                                  | `subscription-updated-notify.regression.spec.ts`                            | New        |
| Pledge shown cancelled while Stripe keeps charging                             | `pledge-cancel.regression.spec.ts`                                          | New        |
| Second receipts or mails on a statement rerun                                  | `receipts.year-end-rerun.regression.spec.ts`                                | New        |
| Free plan reaching a paid feature                                              | Free-plan owner denied on every plan-gated procedure (matrix)               | New        |
| Fractional cents stored                                                        | Schema test, dialog rounding tests; person page open (CRM-2)                | New        |
| Unbounded SMS sends through a join code                                        | Ceiling at 200 per code per day; provider not called past it                | New        |
| Rate limiter wrong under concurrency                                           | 10 concurrent calls, exactly 5 allowed at a limit of 5                      | New        |
| Bulk request beyond the cap                                                    | 2,000 accepted, 2,001 refused; select-all capped at 50,000 (persons router) | New        |
| Query count growing with row count                                             | Five operations compared at two sizes                                       | New        |
| Two workers taking the same job                                                | 2 claimers for 1 job, 5 for 5                                               | New        |
| Page-size caps, job retry and dead-letter, receipt numbering under concurrency | Existing specs                                                              | Existing   |

Not protected: recurring-donation invoices (PAY-1, PAY-2); year boundary (PAY-3); double newsletter
send (JOB-1); the geocode cache (no spec); refund and dispute handling (not inspected); caps on
routers other than persons; per-destination SMS cost.

No test in the suite contacts Stripe, SendGrid, Postmark, Twilio, Google or Microsoft. I inspected
the backend global setup before running anything: it refuses any database whose name does not end
in `_test`.

---

## 11. Ongoing testing policy

Written to `docs/TESTING.md` and linked from `README.md`. It covers which layer a test belongs in,
what each kind of change must come with, authorization and isolation rules, money and mail rules,
the known-defect convention, mocks and fixtures, coverage, end-to-end scope, removal criteria,
flaky-test handling, runtime budgets, and a quarterly review.

Two things I could not update because the paths are write-protected for this session:

- `.claude/skills/pplcrm-testing/SKILL.md` still says the backend is outside the coverage gate
  because `demo-seed.spec.ts` times out under coverage, says root `nx test` covers three projects,
  and does not mention `docs/TESTING.md`, the `it.fails` convention, the query counter helper, or
  that a backend test command with a pipe or a `cd` prefix runs sandboxed and reports zero tests.
- `CLAUDE.md` section 6 does not point to `docs/TESTING.md`.

---

## 12. Audit coverage and limitations

### 12.1 How the work was done

| Stage          | What                                                                                                                              | By                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Baseline       | Ran all six projects with coverage; read CI results                                                                               | Me                 |
| Audit          | Five read-only reviews: permission map, database and cost guards, backend spec quality, frontend spec quality, regression history | Subagents          |
| Strategy       | Chose what to add, what not to, and the known-defect convention                                                                   | Me                 |
| Implementation | Twelve agents, each owning a distinct list of files                                                                               | Subagents (Sonnet) |
| Verification   | Full runs, lint, format, mutation checks, code reading of new defects, review of deletions                                        | Me                 |

Implementation agents and their files: money and mail defects (5 specs); query budgets and
concurrency (5 specs and the helper); historical regressions (6); permission matrix, campaign
isolation, owner protection (3); webhooks, server assembly, CSV export (4); frontend session, 403
and polling (6 new, 1 edited); real-timer waits (6 edited); frontend feature defects (5);
companion, shared library and shared controls (9 new, 4 edited); data grid and removals (1 new,
2 edited, 2 deleted); public routes, code expiry, job row state, SMS ceiling, retention (6);
weak assertions (17 edited). I wrote `libs/common/src/lib/auth.spec.ts`, two search-service tests,
the query ceiling assertion, the configuration changes and both documents.

### 12.2 Checks I ran myself

| Check                                                                                | Result                                                                                                    |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Backend full suite, three times (two under coverage)                                 | 2,658 / 2,658 each time                                                                                   |
| Frontend, common, uxcommon, companion full suites with coverage; website             | All pass; all gates pass                                                                                  |
| `nx lint` for all six projects                                                       | Pass                                                                                                      |
| Root ESLint (the pre-commit configuration) on all 84 changed or new TypeScript files | 0 errors, 3 warnings, all the same import-annotation style rule; two are on lines that predate this audit |
| `prettier --check` on all 89 changed or new files (TypeScript, JSON, YAML, Markdown) | Pass                                                                                                      |
| No production source modified                                                        | Confirmed from `git status`; only specs, one test helper, configuration and documents                     |
| Skipped or focused tests (`.skip`, `.only`, `.todo`)                                 | None                                                                                                      |

### 12.3 Independently verified findings

- D-01, D-02: read `lists.repo.ts:37` and `lists/controller.ts:816-868` against `base.repo.ts`.
- D-04: read the error handler's final branch.
- The search debounce suspicion: read Angular's `debounced()` source; wrote and ran tests.
- Both deleted spec files: read from the last commit.
- Shared-library coverage fell below its gate after the new schema specs loaded previously
  unloaded files (lines 94.39% against 95%). I added tests for `lib/auth.ts` rather than lower the
  gate; it is now 96.05%.

### 12.4 Mutation checks

Run in a scratch copy of the source tree, never in the working tree. Each row is one change to
production code and the tests that failed.

| Production change                                       | Detected by                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------ |
| Route guard no longer URL-encodes the email             | 1 test, `auth-guard.spec.ts`                                             |
| Route guard's scheduled-deletion redirect removed       | 2 tests                                                                  |
| Route guard's unverified-email redirect removed         | 2 tests                                                                  |
| Error service signs out on tRPC FORBIDDEN               | 2 tests, `error.service.forbidden.spec.ts`                               |
| Error service signs out on HTTP 403                     | 1 test                                                                   |
| Token-renewal link treats FORBIDDEN as UNAUTHORIZED     | 1 test, `trpc-refreshlink.forbidden.spec.ts`                             |
| Record-donation dialog stops rounding cents             | 4 tests                                                                  |
| Donation schema accepts fractional cents                | 2 tests                                                                  |
| Role helper treats a null or unknown role as privileged | 6 tests, `lib/auth.spec.ts`                                              |
| Grid in-flight guard removed                            | The UXC-1 expected-failure test reported an unexpected pass, as designed |
| Search debounce shortened to 10 ms                      | 2 tests                                                                  |

11 of 11 detected. **No backend test was mutation-checked**: a copy cannot reach the test database
without copying its credentials file, which I did not do, and I would not mutate production code in
a working tree that other sessions commit from. Backend evidence is the agents' inversion of each
test's expectation, plus the expected-failure tests, which fail against real production behaviour
by construction.

### 12.5 Not verified, not inspected, uncertain

- **Expected-failure tests.** `it.fails` passes on any thrown error, including a broken fixture.
  Each agent reported running its test as a normal test first and quoted the assertion failure, and
  each file has a passing control. I re-checked only UXC-1 myself.
- **Weak-assertion edits (17 files).** Checked by test and assertion counts and by the full suite
  passing, not line by line.
- **CI.** The workflow, companion gate and time limits have not run on a runner. Backend coverage
  is not enabled in CI; whether the suite stays inside its 30 s per-test timeout under coverage on
  a CI runner is unknown.
- **End-to-end tests** were not run locally and not changed. They passed in CI on `51edf4f5`.
- **Not inspected:** `infra/` edge workers, `apps/website` beyond its 5 tests, refund and dispute
  handling, deploy scripts, load behaviour, and visual or accessibility testing.
- **Time zone.** No project pins `TZ`. New time-sensitive tests pin it per file. I did not run the
  suites under another host zone.
- **Regression history** was surveyed by commit title and search, not by reading 57 diffs.

### 12.6 Process incidents

- The first eight audit agents all failed on an account usage limit and were relaunched as five.
- Backend runs empty the one shared test database when they start, so agents took turns through a
  lock directory. One agent started one run without holding the lock; any failure another agent saw
  in that window was re-run. Several agents were stopped for minutes waiting for a permission
  prompt.
- One agent attempted `rm -rf` on the lock directory; it was denied and had no effect.
- Another session committed `51edf4f5` and ran a repository-wide format during this audit. One of
  my coverage runs collided with one of its runs and was repeated.
- I once used an in-place `sed` to change a finding ID in a comment in a new spec file.

---

## 13. Recommended next steps, in order

1. Fix D-02 and D-01 (cross-campaign list delete and read), then D-03.
2. Decide the open defects in 9.2 by money and mail risk: PAY-1, PAY-2, JOB-1, AUTH-1, ARCH-1.
3. Open a pull request with these changes to see the CI workflow edits run, then try adding
   `backend` to the coverage step.
4. Fix D-04 and D-06; both are a few lines.
5. Speed up the four slow backend files (T11-19).
6. Add the four end-to-end journeys in T11-22 and delete the seven duplicate sign-in cases.
7. Update the testing skill and `CLAUDE.md` pointer (section 11).
