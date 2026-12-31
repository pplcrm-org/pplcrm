---
name: pplcrm-schemas-validation
description: "The shared Zod schemas in libs/common that validate every tRPC input and drive frontend forms. USE WHEN adding or editing a *.schema.ts file, defining an AddXObj/UpdateXObj/XObj triad, reusing core.schema helpers, or deciding between .partial() and a hand-written Update variant. EXAMPLES: 'add a Zod schema for the new invoices entity', 'why is UpdateTeamObj hand-written instead of AddTeamObj.partial()', 'what does nameSchema enforce'."
---

# pplCRM: Shared Zod Schemas & Validation

One Zod object is the single source of truth for a payload across three layers: it validates the tRPC input on the backend, it derives the TypeScript type both sides import, and it validates the Angular signal form on the frontend. Get the schema right and all three follow. Schemas live in `libs/common/src/lib/schemas/*.schema.ts`; shared field helpers live in `libs/common/src/lib/schemas/core.schema.ts`.

## The three-shape triad: `AddXObj` / `UpdateXObj` / `XObj`

These are **three different shapes for three different moments**, not redundancy:

- **`AddXObj`** — the create payload. Required fields are required; server-owned fields (`id`, `tenant_id`, `createdby_id`, timestamps) are absent because the server fills them.
- **`UpdateXObj`** — the edit payload. Fields are loosened (optional and/or nullable) so a partial edit is valid.
- **`XObj`** (e.g. `TasksObj`, `WorkflowObj`) — the full read-shape that comes back from the DB: has `id` and every column, typically as `.string()` without the strict create-time constraints.

Real example — `libs/common/src/lib/schemas/tasks.schema.ts` has all three: `AddTaskObj`, `TasksObj` (read-shape with `id`), `UpdateTaskObj`.

The triad is **not always complete**. `libs/common/src/lib/schemas/teams.schema.ts` defines only `AddTeamObj` and `UpdateTeamObj` — no `TeamsObj` read-shape, because the frontend read type is assembled elsewhere (`TeamDetail` in the teams service). Only add the read-shape `XObj` when something actually consumes it as a schema.

## `.partial()` vs. hand-writing the Update variant — both patterns are live

**Pattern A — `AddXObj.partial()`** (`libs/common/src/lib/schemas/workflows.schema.ts`):

```ts
export const UpdateWorkflowObj = AddWorkflowObj.partial().extend({
  trigger_type: triggerTypeSchema.optional(),
  status: workflowStatusSchema.optional(),
});
```

Use this when "editable" means exactly "every Add field, now optional." It stays in lockstep with `AddXObj` automatically — add a field to Add and Update inherits it.

**`.partial()` keeps a field's `.default(...)`.** `AddWorkflowObj` has `trigger_type: ….default('manual')` and `status: ….default('draft')`, so a bare `.partial()` parsed an update that did not mention them as `trigger_type: 'manual'`, `status: 'draft'`: renaming an active automation would also have switched it off and reset its trigger. Re-declare every Add field that has a default, without the default, in the `.extend({...})`, as above. `UpdateMarketingEmailObj` (`marketing.schema.ts`) and `UpdateWorkflowStepObj` do the same; no schema file has a bare `AddXObj.partial()`.

**Pattern B — hand-written field-by-field** (`libs/common/src/lib/schemas/teams.schema.ts`):

```ts
export const UpdateTeamObj = z.object({
  name: nameSchema('Name', 100).nullable().optional(),   // AddTeamObj has it required & non-null
  description: descriptionSchema(1000),
  team_captain_id: optionalIdSchema,
  ...
});
```

**The tradeoff:** `.partial()` can only make fields _optional_ — it cannot change per-field nullability or swap a validator. Pattern B is required when Update needs a field to differ from Add in a way `.partial()` can't express. Two verified cases:

- `UpdateTeamObj.name` is `nameSchema('Name', 100).nullable().optional()` — nullable, which `AddTeamObj.name` (required) is not. `.partial()` would make `name` optional but still reject `null`.
- `UpdateTaskObj.details` uses `notesSchema` (nullable) whereas `AddTaskObj.details` is a plain `z.string().trim().max(10000).optional()` (non-nullable). Different validator, not just optional.

Rule of thumb: reach for `.partial()` first; hand-write only when a field's nullability or validator must diverge from Add.

## The nullable-foreign-key idiom

Optional FK fields use `optionalIdSchema` from core.schema.ts (see `team_captain_id` in teams.schema.ts):

```ts
team_captain_id: optionalIdSchema,
// = idSchema.or(z.literal('').transform(() => null)).nullable().optional()
```

`idSchema` is `z.string().max(19).regex(/^\d+$/)` (core.schema.ts) — a numeric-string DB id of at most 19 digits (the largest Postgres bigint), **not** a UUID (`uuidSchema` is separate). The `.or(z.literal('').transform(() => null))` accepts the empty string an unselected `<select>` sends and turns it into `null`, which clears the reference; the database refuses `''` as an id. `.nullable().optional()` lets the caller send `null` or omit it entirely.

A few schemas still write the chain by hand without the transform (`idSchema.or(z.literal('')).nullable().optional()` in `deliveries.schema.ts` and `join-codes.schema.ts`), so there the `''` reaches the controller. Use `optionalIdSchema` in a new schema.

## `core.schema.ts` helpers — what each actually enforces

Read the whole file; the non-obvious enforced behavior:

| Helper                | Signature / value         | Enforces                                                                              |
| --------------------- | ------------------------- | ------------------------------------------------------------------------------------- |
| `nameSchema`          | `(fieldName, maxLen=100)` | `.trim().min(1, '<field> is required').max(maxLen)` — **required by default**         |
| `descriptionSchema`   | `(maxLen=1000)`           | trim, max, **`.nullable().optional()`**                                               |
| `idSchema`            | value                     | `= dbIdSchema` = numeric-string regex `/^\d+$/`, at most 19 digits                    |
| `optionalIdSchema`    | value                     | `idSchema`, or `''` turned into `null`; nullable, optional                            |
| `uuidSchema`          | value                     | `.uuid()` — distinct from `idSchema`                                                  |
| `emailSchema`         | value                     | trim, **`.toLowerCase()`** (emails are stored in lowercase), max 320, `.email()`      |
| `nullableEmailSchema` | value                     | `emailSchema.or(z.literal('')).nullable().optional()`                                 |
| `phoneSchema`         | `(fieldName)`             | trim, max `PHONE_MAX_LENGTH` (50), nullable, optional                                 |
| `notesSchema`         | value                     | trim, max 10000, nullable, optional                                                   |
| `addressSchema`       | object                    | every text subfield trimmed, capped by `ADDRESS_MAX_LENGTH`, `.nullable().optional()` |

Note `nameSchema`, `descriptionSchema` and `phoneSchema` are **factories** (called with a field name or a length); the rest are ready-made schemas. Reuse these instead of re-declaring `z.string().trim().max(...)` — consistent limits and error copy are the point.

The same file holds the ceilings for what one request may carry. Use them instead of an unbounded `z.array(...)` or `z.string()`:

| Constant             | Value  | For                                                                                 |
| -------------------- | ------ | ----------------------------------------------------------------------------------- |
| `MAX_BULK_IDS`       | 2000   | the id list of a bulk mutation: `z.array(idSchema).min(1).max(MAX_BULK_IDS)`        |
| `MAX_QUERY_IDS`      | 400    | an id list that a **query** takes (a tRPC query travels in the request address)     |
| `MAX_SELECT_ALL_IDS` | 50,000 | what "Select all N matching" may hold, and `selectedIds` of a queued export         |
| `MAX_SEARCH_LENGTH`  | 500    | `searchStr`                                                                         |
| `MAX_FILTER_RULES`   | 500    | the rules of one advanced filter, nested groups included (`queryBuilderNodeSchema`) |

## Where the `z.infer` types live (two conventions)

The `AddXType`/`UpdateXType` aliases are `z.infer<typeof AddXObj>`. Two places define them:

- Older entities centralize them in `libs/common/src/lib/models.ts` (e.g. `AddTeamType`, `UpdateTeamType`, the task types).
- Newer files declare them inline in the schema file (see `BulkUpdateTasksType` in tasks.schema.ts; workflows.schema.ts declares `AddWorkflowType`/`UpdateWorkflowType` inline and `models.ts` declares them a second time).
  Either way they are re-exported by name from `libs/common/src/index.ts`, so consumers import `{ AddTeamObj, AddTeamType, UpdateTeamType }` from the `@common` alias or, as most schema consumers currently do, via a relative path to `libs/common/src` (team-form.ts, teams/trpc.router.ts). Prefer the inline type convention for new schemas — the type sits next to the schema it mirrors.

## How the schema reaches tRPC (backend)

The Zod object is passed straight to `.input(...)`; tRPC validates before your resolver runs. Two shapes:

- Direct, per-procedure (`apps/backend/src/app/modules/teams/trpc.router.ts`):
  ```ts
  add:    authProcedure.input(AddTeamObj).mutation(...)
  update: authProcedure.input(z.object({ id: idSchema, data: UpdateTeamObj })).mutation(...)
  ```
  The update wraps the payload as `{ id, data }` so the id and the partial edit validate together.
- Via the CRUD helper (`apps/backend/src/app/modules/workflows/trpc.router.ts`):
  ```ts
  const crud = createCrudRouter(workflows, AddWorkflowObj, UpdateWorkflowObj, authProcedure);
  ```
  `createCrudRouter(controller, insertSchema, updateSchema, procedure = authProcedure)` (`apps/backend/src/app/lib/crud-router.ts`) wires the same `.input()` validation for standard `add`/`update`/`getById` procedures. The optional fourth argument is the procedure all of them are built on: a plan-gated module passes `authProcedure.use(planFeatureGate(...))` (workflows, lists), an admin-only one passes `adminOrOwnerProcedure` (campaigns). Use the helper when the entity needs no custom procedures.

## How the schema reaches the form (frontend)

The same `AddXObj` validates the Angular signal form (`apps/frontend/src/app/experiences/teams/ui/team-form.ts`):

```ts
protected readonly form = form(this.payload, (p) => {
  validateStandardSchema(p, AddTeamObj);
});
```

`form` and `validateStandardSchema` are imported from `@angular/forms/signals`. Two things worth knowing:

- Which schema the form validates against is **not consistent across the repo** — check the experience you're mirroring. `team-form.ts` validates against `AddTeamObj` even in edit mode (the Update schema only types the wire payload, `UpdateTeamType`), but `household-form.ts` validates against `UpdateHouseholdsObj`, `person-form.ts` against `UpdatePersonsObj`, and `company-form.ts` against `CompanyInputObj` (a single shared shape). If you follow the teams pattern, design the Add schema so field-level validity works for both create and edit.
- The raw `payload` signal holds `''` for empty selects; the `''` branch of `optionalIdSchema` above is what lets those raw values pass validation.

## List paging: bound the SPAN, not just the fields

`getAllOptions` carries four paging numbers. Three of them are what they look like; the fourth pair
is a trap:

| Field                 | Schema                                  | Ceiling                       |
| --------------------- | --------------------------------------- | ----------------------------- |
| `limit`               | `rowCountSchema`                        | `MAX_PAGE_SIZE` (5000)        |
| `offset`              | `rowOffsetSchema`                       | `MAX_ROW_OFFSET` (10,000,000) |
| `startRow` / `endRow` | `rowOffsetSchema` **plus** a span check | span ≤ `MAX_PAGE_SIZE`        |

`listId`, `campaignId` and `userId` of `getAllOptions` are ids as well: digits only, and the `''`
a page sends for "none chosen" is read as no id.

`startRow` and `endRow` are AG-Grid-style page bounds, and every repository turns them into
`LIMIT endRow - startRow`. Bounding each field on its own therefore bounds nothing —
`{ startRow: 0, endRow: 10_000_000 }` passes both field checks and used to reach Postgres as
`LIMIT 10000000`. `getAllOptions` now ends with `.superRefine(refinePageSpan)`, which rejects a
span wider than one page. **Any other schema you write carrying that pair needs the same line** —
the activity router's `getActivities` input is the worked example.

Two properties worth knowing before you change this:

- The refinement survives `.unwrap().extend()` (Zod 4 keeps checks through `extend`), which is
  what `modules/files/trpc.router.ts` relies on. There is a spec for that in `core.schema.spec.ts`.
  `extend` only adds keys: it refuses to loosen a key of the refined base. `exportOptionsSchema`
  in `apps/backend/src/app/lib/jobs/job-payloads.ts` has to loosen five, so it spreads
  `getAllOptions.unwrap().shape` into a new `z.object`, which carries no span check: the span was
  checked when the export was queued (`queueExportInput`), and the second layer below clamps it.
- The schema is only the first of two layers. The backend backstop is
  `apps/backend/src/app/lib/paging.ts` (`resolvePageWindow` / `clampPageLimit` / `clampRowOffset`),
  which every repository that derives a `LIMIT` from the pair calls, so a caller that reaches a
  repository without passing the schema still cannot exceed `MAX_PAGE_SIZE`. `resolvePageWindow`
  uses `startRow`/`endRow` when `endRow` is present, otherwise an explicit `limit` (with
  `offset`), otherwise its default. If you raise or lower
  the ceiling, both layers read the same `MAX_PAGE_SIZE` constant, so change it once in
  `core.schema.ts`.

## Non-goals

- **The `form()` helper mechanics** — `[formField]` binding, `.invalid()`, `.markAsTouched()`, loading gates: owned by `pplcrm-angular-components`. This skill only shows the `validateStandardSchema(p, Schema)` connection point.
- **tRPC procedure internals** — `TRPCError`, transactions, controllers: owned by `pplcrm-trpc-backend`.
- **DB columns / Kysely `Insertable`/`Updateable`** — the schema is not the DB type; migrations and Kysely types are owned by `pplcrm-migrations` and `pplcrm-trpc-backend`.
- **Adding a whole new entity end-to-end** (schema + migration + router + experience): owned by `pplcrm-add-entity`; this skill is just the schema step of that chain.
