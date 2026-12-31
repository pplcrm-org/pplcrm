import { z } from 'zod';

import { quickBooksExportSettings } from './quickbooks-export.schema';
import { customFieldIdOf, parseCustomDate } from '../custom-fields';

export const sortModelItem = z.object({
  colId: z.string(),
  sort: z.enum(['asc', 'desc']),
});

export interface QueryBuilderRuleNode {
  kind: 'rule';
  id: string;
  field: string;
  op: string;
  value?: unknown;
}

export interface QueryBuilderGroupNode {
  kind: 'group';
  id: string;
  conjunction: 'AND' | 'OR';
  rules: QueryBuilderNode[];
}

export type QueryBuilderNode = QueryBuilderRuleNode | QueryBuilderGroupNode;

export function cloneQueryBuilderNode(node: QueryBuilderNode): QueryBuilderNode {
  if (node.kind === 'rule') {
    return { ...node };
  } else {
    return {
      ...node,
      rules: node.rules.map(cloneQueryBuilderNode),
    };
  }
}

/**
 * Most rules one advanced filter may hold, counting every nested group. Each rule adds a condition
 * to the SQL, so an unlimited filter is an unlimited query. The rule builder adds one rule per
 * click and has no limit of its own; real filters have a handful.
 */
export const MAX_FILTER_RULES = 500;

/** Longest search text one list request may carry. Names, emails and addresses are far shorter. */
export const MAX_SEARCH_LENGTH = 500;

const TOO_MANY_RULES = `A filter may have at most ${MAX_FILTER_RULES} rules.`;

/** Whether a filter (validated or not) stays within MAX_FILTER_RULES. Groups count as well. */
function withinRuleLimit(filter: unknown): boolean {
  const pending: unknown[] = [filter];
  for (let seen = 0; pending.length > 0;) {
    const node = pending.pop();
    if (typeof node !== 'object' || node === null || !('rules' in node) || !Array.isArray(node.rules)) continue;
    seen += node.rules.length;
    if (seen > MAX_FILTER_RULES) return false;
    for (const child of node.rules) pending.push(child);
  }
  return true;
}

const OPERATORS_WITHOUT_VALUE: readonly unknown[] = ['isEmpty', 'isNotEmpty', 'empty', 'notempty'];
const COMPARING_OPERATORS: readonly unknown[] = ['gt', 'gte', 'lt', 'lte'];

const readKey = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;

/** Whether a rule can compare with this value: a number, or a date for a custom field, which can hold dates. */
const isComparable = (field: string, text: string): boolean =>
  Number.isFinite(Number(text)) || (customFieldIdOf(field) !== null && parseCustomDate(text) !== null);

/**
 * Whether the rules of a list have one that still needs a value, at any depth. A query skips such a
 * rule, so with it "city contains (blank)" matches everybody. Accepts anything, because it also reads
 * definitions that were stored earlier, and looks at the same tree as the queries do.
 */
export function hasUnfinishedRule(definition: unknown): boolean {
  const pending: unknown[] = [
    readKey(definition, 'advancedFilterModel') || readKey(readKey(definition, 'filterModel'), 'tags_expression'),
  ];
  while (pending.length > 0) {
    const node = pending.pop();
    const children = readKey(node, 'rules');
    if (Array.isArray(children)) {
      pending.push(...children);
      continue;
    }
    const field = readKey(node, 'field');
    if (typeof field !== 'string') continue;
    const op = readKey(node, 'op');
    if (OPERATORS_WITHOUT_VALUE.includes(op)) continue;
    const text = String(readKey(node, 'value') ?? '').trim();
    if (text === '' || (COMPARING_OPERATORS.includes(op) && !isComparable(field, text))) return true;
  }
  return false;
}

const anyQueryBuilderNodeSchema: z.ZodType<QueryBuilderNode> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('rule'),
      id: z.string(),
      field: z.string(),
      op: z.string(),
      value: z.unknown().optional(),
    }),
    z.object({
      kind: z.literal('group'),
      id: z.string(),
      conjunction: z.enum(['AND', 'OR']),
      rules: z.array(anyQueryBuilderNodeSchema),
    }),
  ]),
);

export const queryBuilderNodeSchema: z.ZodType<QueryBuilderNode> = anyQueryBuilderNodeSchema.refine(withinRuleLimit, {
  message: TOO_MANY_RULES,
});

export const oldAdvancedFilterModelSchema = z.object({
  conjunction: z.enum(['AND', 'OR']),
  rules: z
    .array(
      z.object({
        field: z.string(),
        op: z.string(),
        value: z.unknown(),
      }),
    )
    .max(MAX_FILTER_RULES, TOO_MANY_RULES),
});

/**
 * Hard ceiling on how many rows one list request may ask for, and the default the repo applies
 * when a request derives no limit at all. Without this, `getAll` with no paging fields selected
 * every row in the tenant into memory — a request-sized denial of service on any large tenant.
 * Generous on purpose: real grid pages are in the tens, and the largest legitimate consumer
 * (an inline CSV export) sets its own explicit limit and refuses past 50k rather than truncating.
 */
export const MAX_PAGE_SIZE = 5000;

/**
 * Ceiling on a bulk-action id list (delete these, archive those, assign this tag to them).
 * These become `where('id', 'in', ids)`, so an unbounded array is both a huge query and, for
 * destructive actions, an unbounded amount of work behind one request. 2000 matches the cap
 * already used by the duplicate-email check and is far above any real selection.
 */
export const MAX_BULK_IDS = 2000;

/**
 * Ceiling on the id list "Select all N matching" may hold — the ids-only backend query
 * (persons/households `getMatchingIds`) stops here, and the grid then SAYS it selected the first
 * 50,000 rather than claiming all matched. Distinct from MAX_PAGE_SIZE because ids are ~50 bytes
 * of JSON each where a grid row is kilobytes: 50k ids is a ~1MB response and a workable in-memory
 * selection, while 50k full rows would not be. Bulk actions already split any held selection into
 * MAX_BULK_IDS-sized calls, so nothing downstream depends on this fitting one mutation.
 */
export const MAX_SELECT_ALL_IDS = 50_000;

/**
 * Ceiling on an id list that a READ takes as input. A tRPC query travels in the request address,
 * and Node refuses a request whose address and headers together exceed 16 KB. Encoded, an id of the
 * longest kind is 28 characters, so 400 of them stay near 11 KB. A caller with more asks in turns.
 */
export const MAX_QUERY_IDS = 400;

/**
 * The CSV import row cap is PER PLAN since 2026-08-05 (5,000 on Free, 100,000 on paid) — see
 * `importRowsPerFile` on PlanDef and `importRowLimitFor` in `../billing/plans.ts`. The old
 * plan-independent `MAX_IMPORT_ROWS = 5000` constant was removed so no stale 5,000 lurks as
 * "the" cap; the import job's counting pass enforces the tenant's own limit.
 */

/** Ceiling on the byte size of one uploaded import source CSV (50 MB); the server verifies the real blob size, never a client-declared one. */
export const MAX_IMPORT_FILE_BYTES = 50 * 1024 * 1024;

/** A row index/count: a non-negative integer, never a float or a negative that reaches Postgres. */
export const rowCountSchema = z.number().int().min(0).max(MAX_PAGE_SIZE);
/**
 * An offset can legitimately exceed one page's worth of rows, so it is bounded separately —
 * but it is still bounded (finding M13). Unbounded, `offset: 999999999` reached Postgres as
 * a deep OFFSET scan the planner must walk row by row. Ten million rows is far past any real
 * tenant's grid and still cheap to refuse.
 */
export const MAX_ROW_OFFSET = 10_000_000;
export const rowOffsetSchema = z.number().int().min(0).max(MAX_ROW_OFFSET);

/**
 * Bounds the DISTANCE between `startRow` and `endRow`, which is the thing that actually becomes
 * the SQL `LIMIT`.
 *
 * `startRow` and `endRow` are each bounded on their own by `rowOffsetSchema`, and for a while that
 * was mistaken for bounding the page. It is not: `{ startRow: 0, endRow: 10_000_000 }` satisfies
 * both field checks, and every repository turns the pair into `LIMIT endRow - startRow`. So any
 * signed-in caller — a viewer included, since these are queries and the viewer block only covers
 * mutations — could ask for an entire table in one request. This check is the missing one.
 *
 * Attach it with `.superRefine(refinePageSpan)` to any schema that carries the pair.
 */
export function refinePageSpan(value: { startRow?: number; endRow?: number }, ctx: z.RefinementCtx): void {
  const { startRow, endRow } = value;
  if (typeof startRow !== 'number' || typeof endRow !== 'number') return;
  if (endRow - startRow > MAX_PAGE_SIZE) {
    ctx.addIssue({
      code: 'custom',
      path: ['endRow'],
      message: `A single request may span at most ${MAX_PAGE_SIZE} rows (endRow - startRow).`,
    });
  }
}

/** Digits in the largest Postgres bigint (9223372036854775807). */
export const MAX_DB_ID_DIGITS = 19;
export const dbIdSchema = z.string().max(MAX_DB_ID_DIGITS, 'Invalid ID format').regex(/^\d+$/, 'Invalid ID format');
export const uuidSchema = z.string().uuid('Invalid UUID format');
export const idSchema = dbIdSchema;

/**
 * An id among the options of a list page. The database compares it with a number column, so anything
 * but digits is refused here as wrong input. The "" that a page sends for "none chosen" means no id.
 */
const optionIdSchema = idSchema.or(z.literal('').transform(() => undefined)).optional();

export const getAllOptions = z
  .object({
    searchStr: z.string().max(MAX_SEARCH_LENGTH, `Search for at most ${MAX_SEARCH_LENGTH} characters.`).optional(),
    startRow: rowOffsetSchema.optional(),
    endRow: rowOffsetSchema.optional(),
    sortModel: z.array(sortModelItem).optional(),
    filterModel: z
      .record(z.string(), z.unknown())
      // Lists and grids also send the rule builder's filter here, under this key.
      .refine((model) => withinRuleLimit(model['tags_expression']), { message: TOO_MANY_RULES })
      .optional(),
    includeArchived: z.boolean().optional(),
    columns: z.array(z.string()).optional(),
    limit: rowCountSchema.optional(),
    offset: rowOffsetSchema.optional(),
    orderBy: z.array(z.string()).optional(),
    groupBy: z.array(z.string()).optional(),
    tags: z.array(z.string()).optional(),
    issues: z.array(z.string()).optional(),
    type: z.enum(['tag', 'issue']).optional(),
    userId: optionIdSchema,
    entity: z.string().optional(),
    activity: z.string().optional(),
    advancedFilterModel: queryBuilderNodeSchema.or(oldAdvancedFilterModelSchema).optional(),
    listId: optionIdSchema,
    /** Campaigns §15 — the active context; scopes campaign-specific columns/rows (e.g. support level). */
    campaignId: optionIdSchema,
    /**
     * Volunteer/staff status filters (§15) — first-class replacements for the
     * old `tags: ['volunteer']` filter. Plain string arrays here to avoid a
     * circular import with persons.schema; the enum is validated at the column.
     */
    volunteerStatus: z.array(z.string()).optional(),
    staffStatus: z.array(z.string()).optional(),
  })
  .superRefine(refinePageSpan)
  .optional();

export const exportCsvInput = z
  .object({
    options: getAllOptions,
    columns: z.array(z.string()).optional(),
    fileName: z.string().optional(),
  })
  .optional();

export const exportCsvResponse = z.union([
  z.object({
    status: z.literal('processing'),
  }),
  z.object({
    csv: z.string(),
    fileName: z.string(),
    columns: z.array(z.string()),
    rowCount: z.number(),
    status: z.literal('completed').optional(),
  }),
]);

export const exportEntitySchema = z.enum([
  'persons',
  'households',
  'companies',
  'tags',
  'issues',
  'tasks',
  'lists',
  'newsletters',
  'teams',
  'users',
  'volunteer',
  'forms',
  'workflows',
  'donations',
  // The same gifts and their refunds as journal entries. Needs `quickbooks` settings.
  'donations_quickbooks',
]);

/** Logs an export that already downloaded straight to the browser (small/displayed-rows path)
 * so it still shows up in the Exports history — see pplcrm-datagrid. No file is stored server-side,
 * so the resulting record is not re-downloadable. */
export const logInstantExportInput = z.object({
  entity: exportEntitySchema,
  fileName: z.string(),
  rowCount: z.number().int().nonnegative(),
});

export const dataExportRecord = z.object({
  id: z.string(),
  entity: z.string(),
  file_name: z.string(),
  status: z.enum(['pending', 'processing', 'completed', 'failed']),
  row_count: z.number().nullable(),
  error: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  downloadable: z.boolean(),
  /** True when this export was requested by another member and the caller is neither an admin
   *  nor an owner, so the download route and the delete mutation will both refuse them. The
   *  Exports tab lists the whole workspace, so it needs this to withhold the buttons and say
   *  why rather than offering an action that fails. */
  ownedByOther: z.boolean(),
  createdBy: z
    .object({
      id: z.string(),
      name: z.string().nullable(),
      email: z.string().nullable(),
    })
    .nullable()
    .optional(),
});

/**
 * An optional reference to another record: the assignee of a task, the captain of a team. The "" that a
 * picker sends for "nobody" becomes null, which clears the reference; the database refuses "" as an id.
 */
export const optionalIdSchema = idSchema
  .or(z.literal('').transform(() => null))
  .nullable()
  .optional();

export const queueExportInput = z.object({
  entity: exportEntitySchema,
  options: getAllOptions,
  columns: z.array(z.string()).optional(),
  fileName: z.string().optional(),
  /**
   * Export exactly these rows, in this order. The selection already comes from the filters on the
   * page, so `options` then only says whether the page shows the archive and which campaign it is.
   */
  selectedIds: z
    .array(idSchema)
    .min(1, 'At least one ID is required')
    .max(MAX_SELECT_ALL_IDS, 'Too many rows selected for one export')
    .optional(),
  /** Required for `donations_quickbooks`, and read by no other export. */
  quickbooks: quickBooksExportSettings.optional(),
});

/**
 * The longest text of each address part of a household, for the edit form and for the imports: an
 * imported address longer than the form accepts could not be saved again. Public pages cut what a
 * visitor typed to it.
 */
export const ADDRESS_MAX_LENGTH = {
  apt: 50,
  street_num: 50,
  street1: 200,
  street2: 200,
  city: 100,
  state: 100,
  zip: 20,
  country: 100,
} as const;

export const addressSchema = z.object({
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
  formatted_address: z.string().trim().max(500, 'Address is too long').nullable().optional(),
  type: z.string().trim().max(50, 'Type is too long').nullable().optional(),
  apt: z.string().trim().max(ADDRESS_MAX_LENGTH.apt, 'Apt is too long').nullable().optional(),
  street_num: z.string().trim().max(ADDRESS_MAX_LENGTH.street_num, 'Street number is too long').nullable().optional(),
  street1: z.string().trim().max(ADDRESS_MAX_LENGTH.street1, 'Street 1 is too long').nullable().optional(),
  street2: z.string().trim().max(ADDRESS_MAX_LENGTH.street2, 'Street 2 is too long').nullable().optional(),
  city: z.string().trim().max(ADDRESS_MAX_LENGTH.city, 'City is too long').nullable().optional(),
  state: z.string().trim().max(ADDRESS_MAX_LENGTH.state, 'State is too long').nullable().optional(),
  zip: z.string().trim().max(ADDRESS_MAX_LENGTH.zip, 'Zip is too long').nullable().optional(),
  country: z.string().trim().max(ADDRESS_MAX_LENGTH.country, 'Country is too long').nullable().optional(),
});

/**
 * One column's server-side filter as the datagrid posts it inside `filterModel`:
 * an optional comparison `op` (contains/equals/startsWith/isEmpty/…) and the
 * `value` to match. Consumed by BaseRepository.applyColumnFilter /
 * applyCastColumnFilter. `value` is `unknown` because the grid sends strings,
 * numbers, and booleans — coerce with String(...) at the point of use. With `op: 'in'` it is an
 * array, and the column must equal one of its values. Matches
 * the wire shape validated by getAllOptions' `filterModel: z.record(z.unknown())`.
 */
export interface GridColumnFilter {
  op?: string;
  value?: unknown;
}

/** The datagrid's per-column filter bag: column id → its filter. */
export type GridFilterModel = Record<string, GridColumnFilter>;

export const nameSchema = (fieldName: string, maxLen = 100) =>
  z.string().trim().min(1, `${fieldName} is required`).max(maxLen, `${fieldName} is too long`);

export const descriptionSchema = (maxLen = 1000) =>
  z.string().trim().max(maxLen, 'Description is too long').nullable().optional();

/** Email addresses are stored in lowercase, so they are compared exactly. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(320, 'Email is too long')
  .email('Enter a valid email address.');

export const nullableEmailSchema = emailSchema.or(z.literal('')).nullable().optional();
/** The longest first, middle or last name of a person. Public pages cut what a visitor typed to it. */
export const PERSON_NAME_MAX_LENGTH = 100;

/**
 * The longest phone number of a person or household, an extension or a short remark included. The door
 * survey and the CSV imports use the same number: a record is saved whole, so a number that staff could
 * not save again would block every other edit to that record.
 */
export const PHONE_MAX_LENGTH = 50;

export const phoneSchema = (fieldName: string) =>
  z.string().trim().max(PHONE_MAX_LENGTH, `${fieldName} is too long`).nullable().optional();

export const notesSchema = z.string().trim().max(10000, 'Notes are too long').nullable().optional();

/**
 * A rectangle of the world, in the compass words a map uses. Degrees.
 *
 * Shared by every screen that asks the server "what is inside what I am looking at", because a
 * campaign holds far more addresses than a browser can draw and those screens all answer the same
 * way: individually where there are few enough, summarised where there are too many.
 *
 * `east` may be numerically smaller than `west` for a view straddling the 180th meridian. Nothing
 * this product covers does, so a reader of this shape should treat such a rectangle as "no
 * rectangle" and answer for everything rather than returning an empty map.
 */
export const MapViewportObj = z.object({
  north: z.number().min(-90).max(90),
  south: z.number().min(-90).max(90),
  east: z.number().min(-180).max(180),
  west: z.number().min(-180).max(180),
});
export type MapViewportType = z.infer<typeof MapViewportObj>;
