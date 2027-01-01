import { describe, expect, it } from 'vitest';

import {
  CUSTOM_FIELD_CHOICES_MAX,
  CUSTOM_FIELD_NAME_MAX,
  CUSTOM_FIELD_TEXT_MAX,
  type CustomField,
  type CustomFieldType,
  customFieldIdOf,
  customFieldKey,
  customFieldText,
  parseCustomFieldValue,
  readCustomFieldValues,
} from './custom-fields';
import { AddCustomFieldObj } from './schemas/custom-fields.schema';

const field = (field_type: CustomFieldType, choices: string[] = []): CustomField => ({
  id: '7',
  name: 'Shirt',
  field_type,
  choices,
});
/** The stored value, or the reason it was refused. */
const read = (type: CustomFieldType, raw: unknown, choices?: string[]): unknown => {
  const parsed = parseCustomFieldValue(field(type, choices), raw);
  return parsed.ok ? parsed.value : parsed.reason;
};

describe('a value of a custom field', () => {
  it.each(['text', 'number', 'date', 'boolean', 'choice'] as const)('is cleared by a blank in a %s field', (type) => {
    expect(read(type, '  ')).toBeNull();
    expect(read(type, null)).toBeNull();
  });

  it('is a text up to the limit', () => {
    expect(read('text', ` ${'x'.repeat(CUSTOM_FIELD_TEXT_MAX)} `)).toBe('x'.repeat(CUSTOM_FIELD_TEXT_MAX));
    expect(read('text', 'x'.repeat(CUSTOM_FIELD_TEXT_MAX + 1))).toContain('at most 500 characters');
  });

  it.each([
    ['0', 0],
    ['-2.5', -2.5],
    ['1,250.5', 1250.5],
    ['999999999999', 999_999_999_999],
  ])('reads the number %s', (raw, value) => expect(read('number', raw)).toBe(value));

  it.each(['1,25', '1.2.3', '1e5', 'twelve', '$5', '1000000000000'])('refuses %s as a number', (raw) => {
    expect(read('number', raw)).toBe('Shirt must be a number');
  });

  it.each([
    ['2028-02-29', '2028-02-29'],
    ['2027/3/5', '2027-03-05'],
    ['2027-03-05T10:00:00Z', '2027-03-05'],
  ])('reads the date %s', (raw, value) => expect(read('date', raw)).toBe(value));

  // Day first or month first cannot be told apart, so neither is guessed.
  it.each(['2027-02-29', '05/06/2027', '2027-13-01', 'tomorrow'])('refuses %s as a date', (raw) => {
    expect(read('date', raw)).toContain('year-month-day');
  });

  it('is yes or no in the usual spellings', () => {
    expect([true, 'Yes', 'y', 'TRUE', '1'].map((raw) => read('boolean', raw))).toEqual(Array(5).fill(true));
    expect([false, 'No', 'n', 'false', 0].map((raw) => read('boolean', raw))).toEqual(Array(5).fill(false));
    expect(read('boolean', 'maybe')).toBe('Shirt must be Yes or No');
  });

  it('is a choice of the dropdown, stored as the dropdown spells it', () => {
    expect(read('choice', ' small ', ['Small', 'Large'])).toBe('Small');
    expect(read('choice', 'Medium', ['Small', 'Large'])).toBe('Shirt has no choice called “Medium”');
  });

  it('is shown as people read it', () => {
    expect([true, false, null, 0, 'M'].map(customFieldText)).toEqual(['Yes', 'No', '', '0', 'M']);
  });

  it('is read from the stored object only when it can be one', () => {
    expect(readCustomFieldValues({ '1': 'a', '2': false, '3': null, '4': {} })).toEqual({ '1': 'a', '2': false });
    expect([null, [], 'x'].map(readCustomFieldValues)).toEqual([{}, {}, {}]);
  });
});

it('names the column of a field by its id', () => {
  expect(customFieldIdOf(customFieldKey('42'))).toBe('42');
  expect(['custom_field_', 'custom_field_4x', 'first_name'].map(customFieldIdOf)).toEqual([null, null, null]);
});

describe('a new custom field', () => {
  const accepts = (input: unknown): boolean => AddCustomFieldObj.safeParse(input).success;
  const choices = (count: number): string[] => Array.from({ length: count }, (_, i) => `c${i}`);

  it('has a name up to the limit', () => {
    expect(accepts({ name: 'x'.repeat(CUSTOM_FIELD_NAME_MAX), field_type: 'text' })).toBe(true);
    expect(accepts({ name: 'x'.repeat(CUSTOM_FIELD_NAME_MAX + 1), field_type: 'text' })).toBe(false);
    expect(accepts({ name: ' ', field_type: 'text' })).toBe(false);
  });

  it('has choices when it is a dropdown, and only then', () => {
    expect(accepts({ name: 'A', field_type: 'choice', choices: choices(1) })).toBe(true);
    expect(accepts({ name: 'A', field_type: 'choice', choices: [] })).toBe(false);
    expect(accepts({ name: 'A', field_type: 'choice' })).toBe(false);
    expect(accepts({ name: 'A', field_type: 'text', choices: choices(1) })).toBe(false);
  });

  it('has at most fifty choices, each different', () => {
    expect(accepts({ name: 'A', field_type: 'choice', choices: choices(CUSTOM_FIELD_CHOICES_MAX) })).toBe(true);
    expect(accepts({ name: 'A', field_type: 'choice', choices: choices(CUSTOM_FIELD_CHOICES_MAX + 1) })).toBe(false);
    expect(accepts({ name: 'A', field_type: 'choice', choices: ['Red', 'red'] })).toBe(false);
  });
});
