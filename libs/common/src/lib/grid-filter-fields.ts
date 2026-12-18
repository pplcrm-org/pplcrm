import type { GridColumnFilter } from './schemas/core.schema';
import {
  SUPPORT_LEVELS,
  SUPPORT_LEVEL_LABELS,
  VOTING_STATUSES,
  VOTING_STATUS_LABELS,
} from './schemas/campaigns.schema';

/**
 * The columns the People and Households pages may filter on.
 *
 * The list queries ignore a filter on a column they do not know, and the page then shows every
 * row. So both sides read this file: the grid offers only what is listed here, and
 * `grid-filter-fields.spec.ts` in the backend persons module runs every column with every operator
 * against the database. Add a column here only together with its SQL in `persons.repo.ts` or
 * `households.repo.ts`.
 */

export interface GridFilterOption {
  readonly value: string;
  readonly label: string;
}

/**
 * - `text`: free text, every text operator;
 * - `choice`: one value of a fixed set, picked from a select;
 * - `tag`: one of several names on the record. The queries compare one name at a time, so
 *   "does not contain" and "is empty" would give wrong rows and are not offered.
 */
export type GridFilterKind = 'text' | 'choice' | 'tag';

/** `columns`: "+ Add filter", the filter panel and the column header menu. `rules`: the query builder. */
export type GridFilterMenu = 'columns' | 'rules';

export interface GridFilterField {
  readonly kind: GridFilterKind;
  readonly menus: readonly GridFilterMenu[];
  readonly choices?: readonly GridFilterOption[];
}

export interface GridFilterFields {
  readonly fields: Readonly<Record<string, GridFilterField>>;
  /** Whether each boundary map's own column (`area_set_<id>`) can be filtered as text. */
  readonly boundaryMaps: boolean;
}

/**
 * Field-name prefix for a per-map area column: `area_set_<boundary set id>`.
 *
 * The id rather than the label, because the field name is a stable key — the grid persists column
 * order and visibility under it, and a saved sort names it. Renaming a map must not silently reset
 * a person's column layout, and two maps may legitimately share a label.
 */
export const AREA_SET_FIELD_PREFIX = 'area_set_';

export const GRID_FILTER_OPERATORS: Readonly<Record<GridFilterKind, readonly GridFilterOption[]>> = {
  text: [
    { value: 'contains', label: 'contains' },
    { value: 'notContains', label: 'does not contain' },
    { value: 'equals', label: 'equals' },
    { value: 'notEquals', label: 'does not equal' },
    { value: 'startsWith', label: 'starts with' },
    { value: 'endsWith', label: 'ends with' },
    { value: 'isEmpty', label: 'is empty' },
    { value: 'isNotEmpty', label: 'is not empty' },
  ],
  choice: [
    { value: 'equals', label: 'is' },
    // People with no value are left out, as in a smart list's rules, so the words say so.
    { value: 'notEquals', label: 'is set, but not' },
    { value: 'isNotEmpty', label: 'is set' },
    { value: 'isEmpty', label: 'is not set' },
  ],
  tag: [
    { value: 'contains', label: 'contains' },
    { value: 'equals', label: 'equals' },
    { value: 'startsWith', label: 'starts with' },
    { value: 'endsWith', label: 'ends with' },
  ],
};

const EVERY_MENU: readonly GridFilterMenu[] = ['columns', 'rules'];
const TEXT: GridFilterField = { kind: 'text', menus: EVERY_MENU };
const RULE_TEXT: GridFilterField = { kind: 'text', menus: ['rules'] };
const TAG: GridFilterField = { kind: 'tag', menus: EVERY_MENU };

const choice = <T extends string>(values: readonly T[], labels: Record<T, string>): GridFilterField => ({
  kind: 'choice',
  menus: EVERY_MENU,
  choices: values.map((value) => ({ value, label: labels[value] })),
});

export const PEOPLE_FILTER_FIELDS: GridFilterFields = {
  fields: {
    name: TEXT,
    first_name: TEXT,
    last_name: TEXT,
    address: TEXT,
    email: TEXT,
    mobile: TEXT,
    support_level: choice(SUPPORT_LEVELS, SUPPORT_LEVEL_LABELS),
    voting_status: choice(VOTING_STATUSES, VOTING_STATUS_LABELS),
    company_name: TEXT,
    electoral_area: TEXT,
    any_electoral_area: TEXT,
    tags: TAG,
    issues: TAG,
    street_num: TEXT,
    street1: TEXT,
    city: TEXT,
    state: TEXT,
    zip: TEXT,
    country: RULE_TEXT,
    notes: RULE_TEXT,
  },
  boundaryMaps: true,
};

export const HOUSEHOLD_FILTER_FIELDS: GridFilterFields = {
  fields: {
    /** The address, under the name of the column that shows it. */
    household: TEXT,
    city: TEXT,
    tags: TAG,
    issues: TAG,
    electoral_area: TEXT,
    any_electoral_area: TEXT,
  },
  boundaryMaps: true,
};

/** How a column can be filtered in one menu, or null when that menu must not offer it. */
export function gridFilterField(set: GridFilterFields, name: string, menu: GridFilterMenu): GridFilterField | null {
  if (set.boundaryMaps && name.startsWith(AREA_SET_FIELD_PREFIX)) return TEXT;
  const field = Object.hasOwn(set.fields, name) ? set.fields[name] : undefined;
  return field?.menus.includes(menu) ? field : null;
}

/** The named columns one menu offers. Boundary map columns are not included. */
export function gridFilterFieldNames(set: GridFilterFields, menu: GridFilterMenu): string[] {
  return Object.entries(set.fields).flatMap(([name, field]) => (field.menus.includes(menu) ? [name] : []));
}

/** Whether an operator asks about the presence of a value, so it needs none itself. */
export const isValuelessFilterOperator = (op: string): boolean => op === 'isEmpty' || op === 'isNotEmpty';

/** Whether the menus could have produced this filter. A saved filter that fails this is dropped. */
export function isOfferedGridFilter(field: GridFilterField, filter: GridColumnFilter): boolean {
  const op = filter.op ?? 'contains';
  if (!GRID_FILTER_OPERATORS[field.kind].some((offered) => offered.value === op)) return false;
  if (isValuelessFilterOperator(op)) return true;
  if (filter.value == null || String(filter.value).trim() === '') return false;
  return !field.choices || field.choices.some((offered) => offered.value === filter.value);
}
