import type { GridColumnFilter } from './schemas/core.schema';
import { customFieldKey, parseCustomDate, parseCustomNumber } from './custom-fields';
import type { CustomField } from './custom-fields';
import {
  SUPPORT_LEVELS,
  SUPPORT_LEVEL_LABELS,
  VOTING_STATUSES,
  VOTING_STATUS_LABELS,
} from './schemas/campaigns.schema';
import {
  DONATION_METHODS,
  DONATION_METHOD_LABELS,
  DONATION_RECEIPT_STATES,
  DONATION_RECEIPT_STATE_LABELS,
} from './schemas/donations.schema';

/**
 * The columns the People, Households, Companies, Donations and Events and Shifts pages may filter on.
 *
 * The list queries ignore a filter on a column they do not know, and the page then shows every
 * row. So the grid offers only what is listed here, and backend specs run the offered filters against
 * the database: `grid-filter-fields.spec.ts` in the persons module (People, Households),
 * `companies.repo.spec.ts`, and `donations.repo.spec.ts` for the amount, method and receipt status. Add a column here
 * only together with its SQL in the repository of that page.
 */

export interface GridFilterOption {
  readonly value: string;
  readonly label: string;
}

/**
 * - `text`: free text, every text operator;
 * - `choice`: one value of a fixed set, picked from a select; a record may have none;
 * - `status`: like `choice`, but every record has a value, so nothing asks whether it is set;
 * - `number`: how many of something a record has, a whole number from 0;
 * - `amount`: any number, below zero and with decimals too; a record may have none;
 * - `date`: a calendar date, written YYYY-MM-DD; a record may have none;
 * - `tag`: one of several names on the record. The queries compare one name at a time, so
 *   "does not contain" and "is empty" would give wrong rows and are not offered.
 */
export type GridFilterKind = 'text' | 'choice' | 'status' | 'number' | 'amount' | 'date' | 'tag';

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
  status: [
    { value: 'equals', label: 'is' },
    { value: 'notEquals', label: 'is not' },
  ],
  number: [
    { value: 'equals', label: 'equals' },
    { value: 'gt', label: 'more than' },
    { value: 'lt', label: 'fewer than' },
    { value: 'isEmpty', label: 'none' },
  ],
  amount: [
    { value: 'equals', label: 'equals' },
    { value: 'gt', label: 'more than' },
    { value: 'lt', label: 'less than' },
    { value: 'isEmpty', label: 'is empty' },
    { value: 'isNotEmpty', label: 'is not empty' },
  ],
  date: [
    { value: 'equals', label: 'is on' },
    { value: 'gt', label: 'is after' },
    { value: 'lt', label: 'is before' },
    { value: 'isEmpty', label: 'is empty' },
    { value: 'isNotEmpty', label: 'is not empty' },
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
/** For pages without the rule builder. */
const COLUMN_TEXT: GridFilterField = { kind: 'text', menus: ['columns'] };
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

export const COMPANY_FILTER_FIELDS: GridFilterFields = {
  fields: {
    name: COLUMN_TEXT,
    persons_count: { kind: 'number', menus: ['columns'] },
    website: COLUMN_TEXT,
    description: COLUMN_TEXT,
  },
  boundaryMaps: false,
};

export const DONATION_FILTER_FIELDS: GridFilterFields = {
  fields: {
    donor_name: COLUMN_TEXT,
    person_email: COLUMN_TEXT,
    amount: COLUMN_TEXT,
    method: {
      kind: 'status',
      menus: ['columns'],
      choices: DONATION_METHODS.map((value) => ({ value, label: DONATION_METHOD_LABELS[value] })),
    },
    created_at: COLUMN_TEXT,
    receipt_status: {
      kind: 'status',
      menus: ['columns'],
      choices: DONATION_RECEIPT_STATES.map((value) => ({ value, label: DONATION_RECEIPT_STATE_LABELS[value] })),
    },
  },
  boundaryMaps: false,
};

/** Event pages and volunteer events filter on the same two columns. */
export const EVENT_FILTER_FIELDS: GridFilterFields = {
  fields: { name: COLUMN_TEXT, location_address: COLUMN_TEXT },
  boundaryMaps: false,
};

/** How the values of a custom field are filtered, in the menus and in list rules. */
export function customFieldFilter(field: CustomField): GridFilterField {
  switch (field.field_type) {
    case 'text':
      return TEXT;
    case 'number':
      return { kind: 'amount', menus: EVERY_MENU };
    case 'date':
      return { kind: 'date', menus: EVERY_MENU };
    case 'boolean':
      return {
        kind: 'choice',
        menus: EVERY_MENU,
        choices: [
          { value: 'true', label: 'Yes' },
          { value: 'false', label: 'No' },
        ],
      };
    case 'choice':
      return {
        kind: 'choice',
        menus: EVERY_MENU,
        choices: field.choices.map((value) => ({ value, label: value })),
      };
    default: {
      const unknownType: never = field.field_type;
      throw new Error(`Unknown custom field type: ${String(unknownType)}`);
    }
  }
}

/** The set of a page together with the custom fields of the organization. */
export function withCustomFieldFilters(set: GridFilterFields, customFields: readonly CustomField[]): GridFilterFields {
  const added = customFields.map((field) => [customFieldKey(field.id), customFieldFilter(field)] as const);
  return { ...set, fields: { ...set.fields, ...Object.fromEntries(added) } };
}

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

/** The value of a `number` filter, or null when it is not a whole number from 0 to 999,999,999. */
export function parseGridCount(value: unknown): number | null {
  const text = String(value ?? '').trim();
  return /^\d{1,9}$/.test(text) ? Number(text) : null;
}

/** Whether the menus could have produced this filter. A saved filter that fails this is dropped. */
export function isOfferedGridFilter(field: GridFilterField, filter: GridColumnFilter): boolean {
  const op = filter.op ?? 'contains';
  if (!GRID_FILTER_OPERATORS[field.kind].some((offered) => offered.value === op)) return false;
  if (isValuelessFilterOperator(op)) return true;
  if (filter.value == null || String(filter.value).trim() === '') return false;
  if (field.kind === 'number') return parseGridCount(filter.value) !== null;
  if (field.kind === 'amount') return parseCustomNumber(filter.value) !== null;
  if (field.kind === 'date') return parseCustomDate(filter.value) !== null;
  return !field.choices || field.choices.some((offered) => offered.value === filter.value);
}
