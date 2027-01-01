# Testing policy

What a change must be tested with, how the suites are kept honest, and when a test may be removed.
This is the policy. The mechanics — how to run one file, the mocking patterns, the two database
isolation helpers, the lint traps — live in the `pplcrm-testing` skill
(`.claude/skills/pplcrm-testing/SKILL.md`); read that before writing a spec.

Adopted 2026-12-17 from the test audit recorded in `REVIEW11.md`.

## 1. The suites

| Project        | Runner                 | What it runs against                         | Coverage gate (CI)                     |
| -------------- | ---------------------- | -------------------------------------------- | -------------------------------------- |
| `backend`      | Vitest, `node`         | A real, disposable Postgres (`pplcrm_test`)  | Thresholds set, not yet enforced in CI |
| `frontend`     | Vitest, jsdom, TestBed | Mocked tRPC client                           | Yes                                    |
| `companion`    | Vitest, jsdom, TestBed | Mocked REST                                  | Yes                                    |
| `common`       | Vitest                 | Pure functions and Zod schemas               | Yes                                    |
| `uxcommon`     | Vitest, jsdom, TestBed | Components in isolation                      | Yes                                    |
| `website`      | Vitest                 | Content integrity                            | No                                     |
| `edge-workers` | Vitest, `node`         | The three Cloudflare Workers in `infra/`     | No                                     |
| `frontend-e2e` | Playwright             | Real frontend + real backend + real Postgres | n/a                                    |

Run everything with `npx nx test` (all seven unit projects). Each project's thresholds are in its own
`vite.config`.

A pull request runs the suites that its files can break, by the rules in `tools/deploy/changed-parts.mjs`;
a file without a rule runs all of them. A release runs all of them, except that
a release of only the website runs those of the website, `common` and `uxcommon`. A test that reads files of another
project needs a rule there, or a change of those files does not run it until the release.

## 2. Which layer a test belongs in

Put a test at the lowest layer that can actually observe the behaviour. Do not repeat the same
assertion at a higher layer.

| Behaviour                                                                                                                                       | Layer                                                                                                             | Why                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| A calculation, parser, formatter, date rule, plan limit                                                                                         | Unit test in `libs/common` or next to the function                                                                | Fast, exhaustive, no fixtures                                                                  |
| Input limits and shape of a tRPC procedure                                                                                                      | Schema spec in `libs/common` (boundaries on both sides)                                                           | The schema is the contract for both the frontend and the backend                               |
| Anything whose correctness is a SQL fact — tenant or campaign filter, uniqueness, transaction rollback, row lock, counter, ordering, pagination | Backend spec against the real database                                                                            | A mocked query builder returns whatever the test told it to; it cannot catch a missing `WHERE` |
| Who may call a procedure                                                                                                                        | The permission matrix (`modules/trpc.authz-matrix.spec.ts`) plus a real-database denial test for data-level rules | See section 4                                                                                  |
| A Fastify route: status codes, headers, raw body, signature check                                                                               | Route spec through `inject()` on the real server (`fastify.server.spec.ts` is the model)                          | Proves the plugin order and error handler, which unit tests skip                               |
| A component's behaviour                                                                                                                         | Frontend spec: drive the DOM or public methods, assert what the user sees or what request is sent                 |                                                                                                |
| A journey that crosses sign-in, routing and the real backend                                                                                    | Playwright, and only for the short list in section 9                                                              | Slowest and most fragile layer                                                                 |

A router spec that mocks the controller is worth keeping only for what the router itself does:
input validation, the permission gate, and how the request context is mapped. A router test that
only checks "the controller was called" is a pass-through and should not be written.

## 3. What every change must come with

- **New or changed business rule:** tests for the rule at the boundary on both sides (accepted at
  the limit, refused one past it), written before or with the change.
- **Bug fix:** a regression test that fails on the old code and passes on the new, in the same
  commit. Name the file or the test after the behaviour, and put the fixing commit or finding ID in
  a comment. A fix without a test needs a written reason in the commit message.
- **New tRPC procedure:** an entry in the permission matrix (the suite fails until it has one) and a
  schema boundary test if it takes input.
- **New REST address:** an entry in `fastify.server.rest-access.spec.ts` under the rule that protects
  it (the suite fails until it has one), and a denial test for that rule.
- **New reference to an uploaded file** (a column holding a `files` id): a case in
  `lib/file-access.spec.ts`, so someone limited to one campaign cannot fetch another campaign's file.
- **New table or column carrying tenant or campaign data:** a cross-tenant denial case in
  `lib/tenant-isolation-api.spec.ts` and, if campaign-scoped, a case in
  `lib/campaign-isolation-api.spec.ts`.
- **New migration:** the backend suite must pass from an empty database (CI does this on every
  run). A data-changing migration needs a spec that seeds the old shape and asserts the new one.
- **New background job handler:** a test that running it twice does not repeat the side effect
  (mail sent, charge made, row written), and a test of what happens when it fails halfway.
- **New polling loop or timer in the frontend or companion:** a fake-timer test that it stops on
  destroy and stops or backs off when its condition ends.
- **Anything that sends mail or SMS, or charges, refunds or receipts money:** see section 5.

## 4. Authorization and isolation

- `modules/trpc.authz-matrix.spec.ts` lists every public procedure and every admin-or-owner
  procedure by name and checks the real root router against those lists in both directions. Adding
  a procedure, or changing its gate, fails the suite until the list is updated in the same change.
  Review that diff as a permission change, because it is one.
- `fastify.server.rest-access.spec.ts` does the same for every address outside tRPC: each is listed
  under what it requires (staff sign-in, volunteer device, API key, signed event, link code or
  nothing), and is called without it to check that it refuses.
- `UNAUTHORIZED` (401) means "not signed in" and signs the user out on the client; every permission
  denial is `FORBIDDEN` (403). Both directions are tested (`fastify.server.spec.ts`,
  `error.service.forbidden.spec.ts`, `trpc-refreshlink.forbidden.spec.ts`). A new denial path needs
  the same pair.
- Isolation tests assert that the other party's **data never comes back and their row is
  unchanged**, not a particular error code. They use committed rows and a real session, never a
  mocked database.
- Test denials with every role that should be denied, not only the lowest one. Test tenant
  isolation with a non-owner role as well as the owner.
- Never call a state-changing procedure with an identity that is expected to be allowed just to
  prove that it is allowed, unless the test owns every row it can touch.

## 5. Money, mail and other metered side effects

These fail expensively and often silently, so they get the strictest rules.

- Stripe webhook routes are tested with the **real** signature verifier and a test secret
  (`billing-webhook.route.spec.ts`, `donations-webhook.route.spec.ts`). Do not stub
  `constructEvent` in a route test.
- Every webhook handler needs: bad or missing signature refused; the same event delivered twice
  processed once; events arriving out of order; an event for an unknown account acknowledged and
  ignored.
- Amounts are integers in cents end to end. Any dollars-to-cents conversion needs the cases
  19.99, 0.07, 1.15 and 4.35, which a floating-point multiply gets wrong.
- Anything keyed on a calendar year or day (receipts, statements, caps) is tested at the boundary
  with the time zone pinned inside the spec file.
- A provider (Stripe, SendGrid, Postmark, Twilio, Google, Microsoft) is always replaced by a fake.
  No test may reach the network. Assert **how many times** the fake was called, not only the
  response: "refused" and "refused after sending anyway" look the same from the response.
- Caps and rate limits are tested at the limit and one past it, with the assertion that the
  provider was not called once the limit was reached.
- Operations over a list of ids have a query-count test (`lib/query-budgets.spec.ts`, helper
  `lib/test-utils/query-counter.ts`): the same operation on 5 rows and on 50 must issue the same
  number of queries, or stay under a written per-row ceiling.

## 6. Known defects

A confirmed defect that is not being fixed in the same change is recorded as an executable test,
not as a skipped one:

1. Write the test asserting the **correct** behaviour and confirm it fails on its final assertion,
   for the reason the defect describes.
2. Change `it` to `it.fails` and add a comment starting `KNOWN DEFECT <ID>` that states the defect
   in one line and cites where it is documented.
3. Keep a normal, passing control test in the same file that uses the same fixtures, so a broken
   fixture cannot hide inside the expected failure.

`it.fails` passes while the defect exists and **fails the day it is fixed**. The person fixing it
changes `it.fails` to `it` in the same commit. Do not use this for outcomes that depend on real
time, the host time zone or a race, and never use `it.skip` or `it.todo` for a known defect — a
skipped test tells nobody when the defect is fixed. Do not use it for a product decision that has
not been made (for example "should there be a maximum gift size"); record those as open questions.

`grep -rn "KNOWN DEFECT" apps libs` is the live register.

## 7. Mocks, fixtures and test data

- **Mock at the boundary you do not own** — the network, the clock, a payment or mail provider.
  Do not mock the module under test or its direct collaborators just to make setup shorter.
- **Backend:** prefer `useTestTransaction()` (rolled back per test). Use committed rows only when
  the code under test opens its own transaction or the test crosses a real request; then scope
  every row to a random tenant and delete it in `afterAll`. Take `useExclusiveDbLock` for anything
  that reads or sweeps a whole table.
- **Seed by direct insert.** Do not call `signUp` to get a user; it runs password hashing and the
  demo seed and costs about a second per call.
- **Time:** no `setTimeout` sleeps. Use `vi.useFakeTimers()` with
  `vi.advanceTimersByTimeAsync()`, or `vi.waitFor()` on the state the test is about. In backend
  specs fake only `Date` (`{ toFake: ['Date'] }`) so the database driver keeps working. A test that
  computes an expectation from "today" must pin the clock.
- **Negative assertions** ("nothing was sent") come after a positive signal that the operation
  finished.
- **A second record:** a test that updates or deletes one record always has a second record of the
  same kind that must stay unchanged, and checks that it did.
- **Assertions:** assert the value, the row written, or the exact arguments of the call that
  matters. `toBeDefined()`, `toBeTruthy()`, a bare `rejects.toThrow()` and "a mock was called" are
  not sufficient on their own; a rejection is asserted with its code or message.
- **Snapshots:** none exist and none should be added for behaviour. A snapshot is acceptable only
  for a large, stable, human-reviewed artefact, and every update must be read, not accepted.
- **No "should create" tests.** A test that only checks a component or service exists adds a
  number to the count and nothing else.

## 8. Coverage

- Coverage is a floor that catches untested additions, not a target. Do not write a test to move
  the number.
- Thresholds are ratchets: they may be raised, never lowered. If a change drops below one, add
  tests for what it added. Excluding a file from coverage needs a written reason next to the
  exclusion.
- Backend coverage counts **every** source file, including files no spec imports. The other
  projects still count only loaded files, so a new spec that imports a previously unloaded file
  can lower their percentage; the answer is to test that file, as was done for
  `libs/common/src/lib/auth.ts`.
- Expectation by risk, judged on the behaviour rather than the percentage: authentication,
  authorization, tenant and campaign isolation, billing, donations and receipts, outbound mail and
  SMS guards, and background-job retry behaviour should have every branch exercised. Generic CRUD
  screens and presentational components need their behaviour tested, not their markup.

## 9. End-to-end tests

Playwright is reserved for what no lower layer can observe: sign-in, session renewal, sign-out and
revocation in a real browser (`signin.spec.ts`), the route guard, sign-up to first use, the four
journeys in `core-journeys.spec.ts` (public form to CRM, someone limited to one campaign, a
newsletter send, a donation), and the phone app keeping a result through a reload without a signal
(`companion-offline.spec.ts`). These seed their workspace with `support/workspace.ts` instead of
signing up. Keep the list short. An end-to-end case that repeats a component spec with a stubbed
backend should be deleted in favour of the component spec. Select elements by role or label, never
by CSS class. Labels are user-facing text, so a change to the wording of a page searches
`apps/frontend-e2e/src` for the old text in the same commit.

## 10. Removing and consolidating tests

A test may be removed when one of these is true, and the reason is written in the commit message:

- it asserts a value the test itself supplied (a mock's configured return, a stub's constant);
- it only asserts that a mock was called, and the behaviour is covered by a test that asserts the
  outcome;
- it duplicates another test at the same layer with the same inputs;
- the code it covers is gone.

Before deleting, check that each behaviour the test touched is still covered, and run the
project's coverage gate. Never delete, skip or weaken a test because it fails.

## 11. Flaky tests

A test that fails without a code change is a defect in the test, the fixture or the product.

- Do not retry it into passing and do not skip it. Reproduce it (run the file repeatedly; run the
  whole project; run with another time zone) and fix the cause.
- The usual causes here, in order: a real-timer wait with a small margin; rows shared between spec
  files in the one backend database; an expectation computed from the current date; dependence on
  the host time zone.
- If it cannot be fixed the same day, open an issue, mark the test with a comment naming the issue,
  and fix it within the week. Playwright's two CI retries are for browser start-up noise, not a
  place to park an unreliable assertion.

## 12. Runtime budgets

Measured on a developer laptop, 2026-12-17 unless a date is given. The CI rows are GitHub's own times.

| Suite                                        | Budget                | Now                                              |
| -------------------------------------------- | --------------------- | ------------------------------------------------ |
| `backend`                                    | 200 s                 | about 150 s (measured 2026-12-31)                |
| `frontend`                                   | 200 s                 | about 150 s (measured 2026-12-31)                |
| `common`, `uxcommon`, `companion`, `website` | 10 s each             | under 3 s each                                   |
| `edge-workers`                               | 10 s                  | under 3 s (measured 2026-12-22)                  |
| CI `test-backend`, each of 3 parts           | 6 min                 | 3 to 5 min (measured 2026-12-31)                 |
| CI `test-frontend`, each of 3 parts          | 5 min                 | 3 to 4 min (measured 2026-12-31)                 |
| CI `coverage-frontend`                       | 3 min                 | about 2 min (measured 2026-12-31)                |
| CI `test-others`                             | 4 min                 | about 2 min (measured 2026-12-31)                |
| CI `e2e` job                                 | 8 min (hard limit 30) | about 4 min (measured 2026-12-31)                |
| A single spec file                           | 10 s                  | four backend files exceed it (see `REVIEW11.md`) |

A change that pushes a suite past its budget fixes the slow test or raises the budget here with a
reason.

## 13. Ownership and review

- The author of a change owns its tests. The reviewer checks the tests before the code: would each
  one fail if the behaviour broke?
- Whoever changes a permission, a plan limit, a webhook handler, a migration or a job handler
  confirms the matching section above is satisfied.
- Once a quarter: list the ten slowest spec files, the `KNOWN DEFECT` register, and any file under
  `apps/backend/src` with no covered lines; act on each or write down why not. Re-measure the
  budgets in section 12 and raise the coverage ratchets to just under the new figures.
