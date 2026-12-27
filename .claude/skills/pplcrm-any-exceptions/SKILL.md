---
name: pplcrm-any-exceptions
description: The catalogue of intentional `any` in the backend — the three dynamic Kysely builder aliases (AnyQB, AnyEB, AnyJoin), why they are unavoidable, and what to write instead of `any` everywhere else. USE WHEN you hit an `@typescript-eslint/no-explicit-any` warning in apps/backend, are reviewing an `any` and wondering if it is deliberate, or are tempted to add a new `any` or eslint-disable. EXAMPLES 'is this any intentional or a bug', 'can I add an any here', 'how do I get the backend to zero any'.
metadata:
  type: reference
---

# `any` exceptions — what is left, and what to write instead

Production code has three deliberate `any` types, all in `apps/backend/src/app/lib/base.repo.ts`. The
frontend, the companion and the libs have none. **A new `any` outside that list is avoidable.**

## The three aliases

`AnyQB`, `AnyEB` and `AnyJoin`: a select builder, an expression builder and a join builder over some
table. Grid queries pick columns at runtime, left-join and add aliased aggregates, so the filter and
sort helpers really are generic over "some query". Each alias has one `eslint-disable-next-line` with
its reason. Use the alias; never write `SelectQueryBuilder<any, any, any>` or `(eb: any)` again.
A helper that returns a condition returns `Expression<SqlBool>`.

## What to write instead

| Situation                                        | Write                                                                                    |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| A page's record or list                          | `RouterOutputs['teams']['getById']` from `services/api/trpc-types.ts`                    |
| What a service method takes                      | `RouterInputs['volunteer']['add']`                                                       |
| `getOneById` / `getOneBy` result                 | nothing: it is `Selectable<Models[T]>` already                                           |
| A row of `getAllWithCounts` with runtime columns | `Record<string, unknown>`, read by a small `toTeamTask(row)` function                    |
| Gmail and Microsoft Graph JSON                   | the interfaces in `gmail-payload.ts` and `graph-payload.ts`                              |
| Options passed to a tRPC call                    | the call itself: `.mutate(input, { context: { skipErrorHandler: true } })` needs no cast |
| Stored JSON (activity metadata, email headers)   | `unknown`, narrowed by a function such as `asRecord`                                     |
| A form whose fields come from configuration      | `FieldTree<Record<string, unknown>>` and one typed getter per kind of field              |

`createCrudRouter` infers its answers from the controller it is given, so
`RouterOutputs['companies']['getById']` is a company. Do not widen its `CrudController` type to `any`:
that turns every generic `getById` in the frontend back into `any`.

Why it matters: typing these pages uncovered real bugs, such as a team page that looked up a
`createdby_id` the server never sends. A test had invented the same field, so it passed.

## The lint rule

`no-explicit-any` is an **error** (root `eslint.config.cjs`), so a new `any` stops the commit and fails
the CI lint job. For the frontend, companion and uxcommon only the root config has the rule: `nx lint`
of those projects does not report it, the pre-commit hook and CI's changed-files step do. Do not add an
`eslint-disable` to get past it; a real new exception gets a named alias, a reason, and a line here.

## Tests

The rule is off for `**/*.spec.ts` and `**/_migrations/**` (also in the root config).
The `test-utils` folders keep five, which reach the test database behind the repositories.
