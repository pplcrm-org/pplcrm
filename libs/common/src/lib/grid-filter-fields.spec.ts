import { describe, expect, it } from 'vitest';

import {
  COMPANY_FILTER_FIELDS,
  DONATION_FILTER_FIELDS,
  isOfferedGridFilter,
  parseGridCount,
} from './grid-filter-fields';
import type { GridFilterFields } from './grid-filter-fields';

const offered = (set: GridFilterFields, name: string, op: string, value: unknown): boolean => {
  const field = set.fields[name];
  if (!field) throw new Error(`${name} is not listed`);
  return isOfferedGridFilter(field, { op, value });
};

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

  it('accepts a receipt status only as one of the states the column shows', () => {
    expect(offered(DONATION_FILTER_FIELDS, 'receipt_status', 'notEquals', 'none')).toBe(true);
    expect(offered(DONATION_FILTER_FIELDS, 'receipt_status', 'equals', 'sent')).toBe(false);
    expect(offered(DONATION_FILTER_FIELDS, 'receipt_status', 'isEmpty', '')).toBe(false);
  });
});
