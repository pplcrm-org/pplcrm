/**
 * Custom fields: the fields an organization adds to its people.
 *
 * The definitions are rows of `custom_fields`. The values are one JSON object per person,
 * `persons.custom_fields`, keyed by the id of the definition, so a rename changes no person. A key is
 * present only when the field has a value. What is stored for each type:
 *
 * - `text`, `choice`: a string that is not blank;
 * - `number`: a JSON number;
 * - `date`: the string YYYY-MM-DD;
 * - `boolean`: true or false.
 *
 * The type of a field never changes, so a stored value always fits its definition.
 */
export const CUSTOM_FIELD_TYPES = ['text', 'number', 'date', 'boolean', 'choice'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const CUSTOM_FIELD_TYPE_LABELS: Record<CustomFieldType, string> = {
  text: 'Text',
  number: 'Number',
  date: 'Date',
  boolean: 'Yes or no',
  choice: 'Dropdown',
};

/** How many custom fields one organization may have, on every plan. The website states this number. */
export const CUSTOM_FIELD_LIMIT = 20;
export const CUSTOM_FIELD_NAME_MAX = 60;
export const CUSTOM_FIELD_TEXT_MAX = 500;
export const CUSTOM_FIELD_CHOICES_MAX = 50;
export const CUSTOM_FIELD_CHOICE_MAX_LENGTH = 100;
/** Numbers above this would lose digits in JavaScript once they have decimals. */
const CUSTOM_FIELD_NUMBER_MAX = 999_999_999_999;

export type CustomFieldValue = string | number | boolean;
/** Values by field id. */
export type CustomFieldValues = Readonly<Record<string, CustomFieldValue>>;

export interface CustomField {
  readonly id: string;
  readonly name: string;
  readonly field_type: CustomFieldType;
  /** The values of a dropdown, in the order they are offered. Empty for other types. */
  readonly choices: readonly string[];
}

/**
 * The name of a custom field where columns of a person are named: the grid, list rules, imports and
 * exports. It holds the id and not the label, because saved column layouts and lists store it.
 */
export const CUSTOM_FIELD_KEY_PREFIX = 'custom_field_';
export const CUSTOM_FIELD_KEY_PATTERN = /^custom_field_\d{1,19}$/;

export const customFieldKey = (id: string): string => `${CUSTOM_FIELD_KEY_PREFIX}${id}`;

/** The field id in a key made by `customFieldKey`, or null for any other column name. */
export function customFieldIdOf(key: string): string | null {
  return CUSTOM_FIELD_KEY_PATTERN.test(key) ? key.slice(CUSTOM_FIELD_KEY_PREFIX.length) : null;
}

/** A number as people type it, with or without thousands separators ("1,250.5"), or null. */
export function parseCustomNumber(value: unknown): number | null {
  const text = String(value ?? '').trim();
  if (!/^-?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(text)) return null;
  const number = Number(text.replaceAll(',', ''));
  return Math.abs(number) <= CUSTOM_FIELD_NUMBER_MAX ? number : null;
}

/** A real calendar date written year first, as YYYY-MM-DD, or null. A time after it is left out. */
export function parseCustomDate(value: unknown): string | null {
  const parts = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ]\d{2}:\d{2}.*)?$/.exec(String(value ?? '').trim());
  if (!parts) return null;
  const [year, month, day] = parts.slice(1).map(Number);
  if (!year || !month || !day) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCFullYear(year);
  const real = date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real ? date.toISOString().slice(0, 10) : null;
}

const YES_WORDS: readonly string[] = ['yes', 'y', 'true', '1'];
const NO_WORDS: readonly string[] = ['no', 'n', 'false', '0'];

export type ParsedCustomFieldValue =
  { readonly ok: true; readonly value: CustomFieldValue | null } | { readonly ok: false; readonly reason: string };

/**
 * Read a typed, posted or imported value for a field. Blank is null, which clears the field. Otherwise
 * the value as it is stored, or the reason it does not fit, in words for the user.
 */
export function parseCustomFieldValue(field: CustomField, raw: unknown): ParsedCustomFieldValue {
  const text = String(raw ?? '').trim();
  if (text === '') return { ok: true, value: null };
  const read = (value: CustomFieldValue | null | undefined, expected: string): ParsedCustomFieldValue =>
    value == null ? { ok: false, reason: `${field.name} ${expected}` } : { ok: true, value };

  switch (field.field_type) {
    case 'text':
      return read(
        text.length <= CUSTOM_FIELD_TEXT_MAX ? text : null,
        `can be at most ${CUSTOM_FIELD_TEXT_MAX} characters`,
      );
    case 'number':
      return read(parseCustomNumber(text), 'must be a number');
    case 'date':
      return read(parseCustomDate(text), 'must be a date written as year-month-day, such as 2026-05-31');
    case 'boolean': {
      const word = text.toLowerCase();
      return read(YES_WORDS.includes(word) ? true : NO_WORDS.includes(word) ? false : null, 'must be Yes or No');
    }
    case 'choice': {
      const wanted = text.toLowerCase();
      return read(
        field.choices.find((choice) => choice.toLowerCase() === wanted),
        `has no choice called “${text.slice(0, CUSTOM_FIELD_CHOICE_MAX_LENGTH)}”`,
      );
    }
    default: {
      const unknownType: never = field.field_type;
      throw new Error(`Unknown custom field type: ${String(unknownType)}`);
    }
  }
}

/** A stored value as text: "Yes" or "No" for a yes-or-no field, otherwise as stored. Blank when there is none. */
export function customFieldText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

/** The custom field values in a `persons.custom_fields` column read from the database or the API. */
export function readCustomFieldValues(stored: unknown): CustomFieldValues {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {};
  const values: Record<string, CustomFieldValue> = {};
  for (const [id, value] of Object.entries(stored)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') values[id] = value;
  }
  return values;
}
