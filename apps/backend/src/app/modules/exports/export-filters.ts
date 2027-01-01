import type { Kysely } from 'kysely';
import type { GridColumnFilter, GridFilterFields } from '../../../../../../libs/common/src';
import {
  AREA_SET_FIELD_PREFIX,
  COMPANY_FILTER_FIELDS,
  DONATION_FILTER_FIELDS,
  HOUSEHOLD_FILTER_FIELDS,
  PEOPLE_FILTER_FIELDS,
  customFieldIdOf,
  gridFilterFieldNames,
  isOfferedGridFilter,
} from '../../../../../../libs/common/src';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { HOUSEHOLD_STATS_RULE_FIELDS, PERSON_STATS_RULE_FIELDS } from '../../lib/engagement-stats';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { CustomFieldsRepo } from '../../lib/custom-fields.repo';
import { listAreaSetColumns } from '../households/electoral-areas';

/**
 * Which filters each export table's list query applies.
 *
 * The list queries ignore a filter they do not know. On a page that shows too many rows; in an
 * export it would write the whole table into a file that claims to be filtered. So the export is
 * refused when a request carries an active filter that is not declared here. The export filters
 * spec runs a real export for every declared column, so a name that the query does not read fails
 * there. The search text is not declared: every table applies it.
 */

type ExportOptions = Partial<JobPayloadOf<'export_csv'>['options']>;

/** Filters that are their own request field, with the words a refusal uses for them. */
const OPTION_LABELS = {
  tags: 'tags',
  issues: 'issues',
  listId: 'list',
  volunteerStatus: 'volunteer status',
  staffStatus: 'staff status',
  includeArchived: 'archived records',
} as const;
type OptionFilter = keyof typeof OPTION_LABELS;

/**
 * How a list query reads one column filter:
 *  - `operators`: every operator, through `applyColumnFilter`;
 *  - `valueRequired`: every operator, but ignored without a value;
 *  - `contains` / `exact`: one fixed comparison that ignores the operator;
 *  - `number`: an operator with a whole number, or "none";
 *  - `yesNo`: a boolean, where `false` is a value too.
 */
type ColumnKind = 'operators' | 'valueRequired' | 'contains' | 'exact' | 'number' | 'yesNo';

export interface ExportFilterSupport {
  readonly options: readonly OptionFilter[];
  readonly columns: Readonly<Record<string, ColumnKind>>;
  /** Rule-builder fields compared as text. */
  readonly ruleFields: readonly string[];
  /** Rule-builder fields compared as numbers. */
  readonly numericRuleFields: readonly string[];
  /** Whether columns and rules may name one boundary map (`area_set_<id>`). */
  readonly boundaryMaps: boolean;
}

const columnsOf = (kind: ColumnKind, names: readonly string[]): Record<string, ColumnKind> =>
  Object.fromEntries(names.map((name) => [name, kind]));

const simpleTable = (
  columns: Record<string, ColumnKind>,
  options: readonly OptionFilter[] = [],
): ExportFilterSupport => ({ options, columns, ruleFields: [], numericRuleFields: [], boundaryMaps: false });

/** The columns a page offers as filters, except tags and issues, which need a value. */
const offeredColumns = (set: GridFilterFields): Record<string, ColumnKind> =>
  Object.fromEntries(
    gridFilterFieldNames(set, 'columns').flatMap((name): [string, ColumnKind][] => {
      const kind = set.fields[name]?.kind;
      if (kind === 'tag') return [];
      return [[name, kind === 'number' ? 'number' : 'operators']];
    }),
  );

const ADDRESS_FIELDS = ['city', 'state', 'street1', 'street_num', 'zip'] as const;
/** The one activity-history field that is a yes/no, compared as text. */
const PLEDGE_FIELD = 'has_active_pledge';

/** Keyed by table, like `EXPORT_TABLE_COLUMNS`. A table without an entry applies no filter. */
export const EXPORT_FILTER_SUPPORT: Readonly<Record<string, ExportFilterSupport>> = {
  persons: {
    options: ['tags', 'issues', 'listId', 'volunteerStatus'],
    columns: {
      ...offeredColumns(PEOPLE_FILTER_FIELDS),
      ...columnsOf('valueRequired', ['tags', 'issues']),
    },
    ruleFields: [
      ...gridFilterFieldNames(PEOPLE_FILTER_FIELDS, 'rules'),
      // Offered by the smart-list rule builder only.
      ...['volunteer_status', 'staff_status', 'senior', 'deceased', 'do_not_contact'],
      ...['subscription_status', PLEDGE_FIELD, 'tag'],
    ],
    numericRuleFields: PERSON_STATS_RULE_FIELDS.filter((field) => field !== PLEDGE_FIELD),
    boundaryMaps: true,
  },
  households: {
    options: ['tags', 'issues', 'listId'],
    columns: {
      ...offeredColumns(HOUSEHOLD_FILTER_FIELDS),
      ...columnsOf('operators', ['street2', 'home_phone', ...ADDRESS_FIELDS]),
      ...columnsOf('valueRequired', ['tags', 'issues']),
    },
    ruleFields: [
      ...gridFilterFieldNames(HOUSEHOLD_FILTER_FIELDS, 'rules'),
      ...['street2', 'country', 'home_phone', 'tag', ...ADDRESS_FIELDS],
    ],
    numericRuleFields: HOUSEHOLD_STATS_RULE_FIELDS,
    boundaryMaps: true,
  },
  companies: simpleTable(offeredColumns(COMPANY_FILTER_FIELDS)),
  tags: simpleTable(columnsOf('contains', ['name', 'description'])),
  tasks: simpleTable(
    {
      ...columnsOf('contains', ['name', 'due_at', 'assigned_to', 'createdby_id']),
      ...columnsOf('exact', ['status', 'priority', 'team_id']),
    },
    ['includeArchived'],
  ),
  lists: simpleTable({
    ...columnsOf('contains', ['name', 'description', 'created_by', 'updated_at']),
    ...columnsOf('exact', ['object']),
  }),
  newsletters: simpleTable({
    ...columnsOf('contains', ['name', 'subject', 'summary', 'send_date', 'updated_at']),
    ...columnsOf('exact', ['status', 'delivered_count', 'total_recipients', 'open_rate', 'click_rate']),
  }),
  teams: simpleTable({
    ...columnsOf('contains', ['name']),
    ...columnsOf('exact', ['team_captain_id', 'team_lead_user_id']),
  }),
  authusers: simpleTable({ verified: 'yesNo', role: 'exact' }),
  volunteer_events: simpleTable(columnsOf('operators', ['name', 'location_address']), ['includeArchived']),
  web_forms: simpleTable({ ...columnsOf('contains', ['name', 'description']), status: 'exact' }),
  workflows: simpleTable({ name: 'contains', ...columnsOf('exact', ['status', 'trigger_type']) }),
  // `donation_scope` is the tab of the page: all gifts, or those that are not part of a monthly pledge.
  donations: simpleTable({ ...offeredColumns(DONATION_FILTER_FIELDS), donation_scope: 'exact' }),
  user_activity: simpleTable({}),
};

const NO_FILTERS = simpleTable({});
/** The key under which a grid may put the rule builder's filter inside `filterModel`. */
const RULES_IN_FILTER_MODEL = 'tags_expression';
const VALUELESS_OPERATORS: ReadonlySet<string> = new Set(['isEmpty', 'isNotEmpty', 'empty', 'notempty']);
const NUMBER_OPERATORS: ReadonlySet<string> = new Set([
  ...['eq', 'neq', 'equals', 'notEquals', 'gt', 'gte', 'lt', 'lte'],
  ...VALUELESS_OPERATORS,
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isBlank(value: unknown): boolean {
  if (value == null) return true;
  if (Array.isArray(value)) return value.every(isBlank);
  return String(value).trim() === '';
}

/** A filter with no value does nothing, so it is not a filter the user has set. */
const isActive = (filter: GridColumnFilter): boolean =>
  VALUELESS_OPERATORS.has(filter.op ?? '') || !isBlank(filter.value);

function columnApplies(kind: ColumnKind | undefined, filter: GridColumnFilter): boolean {
  const op = filter.op || 'contains';
  switch (kind) {
    case undefined:
      return false;
    case 'operators':
      return true;
    case 'valueRequired':
      return Boolean(filter.value);
    case 'contains':
      return Boolean(filter.value) && op === 'contains';
    case 'exact':
      return Boolean(filter.value) && (op === 'contains' || op === 'equals');
    case 'number':
      return isOfferedGridFilter({ kind: 'number', menus: [] }, filter);
    case 'yesNo':
      return !isBlank(filter.value) && (op === 'contains' || op === 'equals');
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function ruleApplies(support: ExportFilterSupport, field: string, rule: GridColumnFilter): boolean {
  if (support.ruleFields.includes(field)) return true;
  if (!support.numericRuleFields.includes(field)) return false;
  const op = rule.op || 'equals';
  if (VALUELESS_OPERATORS.has(op)) return true;
  return NUMBER_OPERATORS.has(op) && Number.isFinite(Number(String(rule.value ?? '').trim()));
}

/** Every rule in a rule-builder filter that has a value, from any depth. */
function activeRules(node: unknown): { field: string; rule: GridColumnFilter }[] {
  if (!isRecord(node)) return [];
  if (Array.isArray(node['rules'])) return node['rules'].flatMap(activeRules);
  if (typeof node['field'] !== 'string') return [];
  const rule = { op: typeof node['op'] === 'string' ? node['op'] : undefined, value: node['value'] };
  return isActive(rule) ? [{ field: node['field'], rule }] : [];
}

/**
 * The active filters in `opts` that an export of `table` would ignore, in the words a refusal
 * uses. Empty when the export will hold exactly the rows its filters match.
 */
async function ignoredExportFilters(
  db: Kysely<Models>,
  tenantId: string,
  table: string,
  opts: ExportOptions,
): Promise<string[]> {
  const support = EXPORT_FILTER_SUPPORT[table] ?? NO_FILTERS;
  const ignored = new Set<string>();

  const setOptions: Record<OptionFilter, boolean> = {
    tags: !isBlank(opts.tags),
    issues: !isBlank(opts.issues),
    listId: !isBlank(opts.listId),
    volunteerStatus: !isBlank(opts.volunteerStatus),
    staffStatus: !isBlank(opts.staffStatus),
    includeArchived: opts.includeArchived === true,
  };
  for (const option of Object.keys(OPTION_LABELS) as OptionFilter[]) {
    if (setOptions[option] && !support.options.includes(option)) ignored.add(OPTION_LABELS[option]);
  }

  // A map that has since been deleted is ignored by the list query, so check the ones named.
  let mapFields: ReadonlySet<string> | undefined;
  const namesBoundaryMap = async (field: string): Promise<boolean> => {
    if (!support.boundaryMaps || !field.startsWith(AREA_SET_FIELD_PREFIX)) return false;
    mapFields ??= new Set((await listAreaSetColumns(db, tenantId)).map((column) => column.field));
    return mapFields.has(field);
  };

  // The people query refuses a custom field that was deleted. Named here, the refusal comes sooner.
  let customFieldIds: ReadonlySet<string> | undefined;
  const namesCustomField = async (name: string): Promise<boolean> => {
    const id = customFieldIdOf(name);
    if (table !== 'persons' || id === null) return false;
    customFieldIds ??= new Set((await new CustomFieldsRepo().list(tenantId)).map((field) => field.id));
    return customFieldIds.has(id);
  };
  const namesOwnField = async (name: string): Promise<boolean> =>
    (await namesBoundaryMap(name)) || (await namesCustomField(name));

  const { [RULES_IN_FILTER_MODEL]: rulesInFilterModel, ...columnFilters } = opts.filterModel ?? {};
  for (const [column, raw] of Object.entries(columnFilters)) {
    const filter: GridColumnFilter = isRecord(raw)
      ? { op: typeof raw['op'] === 'string' ? raw['op'] : undefined, value: raw['value'] }
      : { value: raw };
    if (!isActive(filter)) continue;
    const applies = isRecord(raw) && columnApplies(support.columns[column], filter);
    if (!applies && !(isRecord(raw) && (await namesOwnField(column)))) ignored.add(column);
  }

  // The list queries read one rule filter: their own field first, then the one in `filterModel`.
  const rules = opts.advancedFilterModel ?? rulesInFilterModel;
  const unread = opts.advancedFilterModel != null ? rulesInFilterModel : undefined;
  // A single rule outside a group is skipped by the list queries as well.
  const grouped = isRecord(rules) && Array.isArray(rules['rules']);
  for (const { field, rule } of activeRules(rules)) {
    if (!grouped || !(ruleApplies(support, field, rule) || (await namesOwnField(field)))) ignored.add(field);
  }
  for (const { field } of activeRules(unread)) ignored.add(field);

  return [...ignored];
}

/** The refusal for a request whose file would hold rows its filters exclude, or null to go ahead. */
export async function exportFilterProblem(
  db: Kysely<Models>,
  tenantId: string,
  table: string,
  opts: ExportOptions,
): Promise<string | null> {
  const ignored = await ignoredExportFilters(db, tenantId, table, opts);
  if (ignored.length === 0) return null;
  return `This export cannot apply these filters: ${ignored.join(', ')}. Nothing was exported. Remove them and try again.`;
}
