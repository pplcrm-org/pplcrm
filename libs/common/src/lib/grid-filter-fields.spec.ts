import { describe, expect, it } from 'vitest';

import {
  AREA_SET_FIELD_PREFIX,
  COMPANY_FILTER_FIELDS,
  DONATION_FILTER_FIELDS,
  HOUSEHOLD_FILTER_FIELDS,
  PEOPLE_FILTER_FIELDS,
  gridFilterField,
  gridFilterFieldNames,
  isOfferedGridFilter,
  parseGridCount,
} from './grid-filter-fields';
import type { GridFilterFields } from './grid-filter-fields';

const offered = (set: GridFilterFields, name: string, op: string, value: unknown): boolean => {
  const field = set.fields[name];
  if (!field) throw new Error(`${name} is not listed`);
  return isOfferedGridFilter(field, { op, value });
};

describe('gridFilterField', () => {
  it('offers a field only in the menus that list it', () => {
    expect(gridFilterField(PEOPLE_FILTER_FIELDS, 'email', 'columns')?.kind).toBe('text');
    expect(gridFilterField(PEOPLE_FILTER_FIELDS, 'notes', 'rules')?.kind).toBe('text');
    expect(gridFilterField(PEOPLE_FILTER_FIELDS, 'notes', 'columns')).toBeNull();
    expect(gridFilterField(COMPANY_FILTER_FIELDS, 'persons_count', 'rules')).toBeNull();
  });

  it('refuses a name that is not listed, including one every object inherits', () => {
    expect(gridFilterField(PEOPLE_FILTER_FIELDS, 'password', 'columns')).toBeNull();
    expect(gridFilterField(PEOPLE_FILTER_FIELDS, 'constructor', 'columns')).toBeNull();
  });

  it('offers boundary map columns only on pages that have them', () => {
    const column = `${AREA_SET_FIELD_PREFIX}12`;
    expect(gridFilterField(HOUSEHOLD_FILTER_FIELDS, column, 'columns')?.kind).toBe('text');
    expect(gridFilterField(COMPANY_FILTER_FIELDS, column, 'columns')).toBeNull();
  });
});

describe('gridFilterFieldNames', () => {
  it('names the fields of one menu', () => {
    expect(gridFilterFieldNames(COMPANY_FILTER_FIELDS, 'columns')).toEqual([
      'name',
      'persons_count',
      'website',
      'description',
    ]);
    expect(gridFilterFieldNames(COMPANY_FILTER_FIELDS, 'rules')).toEqual([]);
    expect(gridFilterFieldNames(PEOPLE_FILTER_FIELDS, 'columns')).not.toContain('notes');
    expect(gridFilterFieldNames(PEOPLE_FILTER_FIELDS, 'rules')).toContain('notes');
  });
});

describe('parseGridCount', () => {
  it.each([
    ['0', 0],
    [' 12 ', 12],
    [7, 7],
    ['999999999', 999_999_999],
  ])('reads %o', (value, count) => expect(parseGridCount(value)).toBe(count));

  it.each(['', null, undefined, 'many', '-1', '1.5', '1e3', '1,000', '1000000000', '1; DROP TABLE'])(
    'refuses %o',
    (value) => expect(parseGridCount(value)).toBeNull(),
  );
});

describe('isOfferedGridFilter', () => {
  it('accepts a number filter only with one of its operators and a whole number, or "none"', () => {
    expect(offered(COMPANY_FILTER_FIELDS, 'persons_count', 'gt', '3')).toBe(true);
    expect(offered(COMPANY_FILTER_FIELDS, 'persons_count', 'isEmpty', '')).toBe(true);
    expect(offered(COMPANY_FILTER_FIELDS, 'persons_count', 'contains', '3')).toBe(false);
    expect(offered(COMPANY_FILTER_FIELDS, 'persons_count', 'gt', 'many')).toBe(false);
  });

  it('accepts a payment method only as one of the stored values', () => {
    expect(offered(DONATION_FILTER_FIELDS, 'method', 'equals', 'bank_transfer')).toBe(true);
    expect(offered(DONATION_FILTER_FIELDS, 'method', 'contains', 'bank')).toBe(false);
  });

  it('accepts a receipt status only as one of the states the column shows', () => {
    expect(offered(DONATION_FILTER_FIELDS, 'receipt_status', 'notEquals', 'none')).toBe(true);
    expect(offered(DONATION_FILTER_FIELDS, 'receipt_status', 'equals', 'sent')).toBe(false);
    expect(offered(DONATION_FILTER_FIELDS, 'receipt_status', 'isEmpty', '')).toBe(false);
  });
});
