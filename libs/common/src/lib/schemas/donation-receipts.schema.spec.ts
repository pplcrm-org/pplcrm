import { describe, expect, it } from 'vitest';

import { MAX_ROW_OFFSET } from './core.schema';
import {
  CancelReceiptObj,
  IssueCumulativeReceiptObj,
  IssueReceiptObj,
  ListReceiptsObj,
  ReissueReceiptObj,
  RECEIPT_KINDS,
  RunYearEndStatementsObj,
} from './donation-receipts.schema';

describe('advantageCents (money handed back to the donor)', () => {
  const issue = (advantageCents: unknown): boolean =>
    IssueReceiptObj.safeParse({ donationId: '5', advantageCents }).success;

  it.each([
    ['zero', 0, true],
    ['a normal amount', 2500, true],
    ['absent', undefined, true],
    ['negative', -1, false],
    ['fractional', 19.99, false],
    ['NaN', Number.NaN, false],
    ['a numeric string', '2500', false],
    ['an unsafe integer', Number.MAX_SAFE_INTEGER + 2, false],
  ])('%s -> accepted: %s', (_label, value, expected) => {
    expect(issue(value)).toBe(expected);
  });

  it('applies to cumulative receipts too', () => {
    expect(IssueCumulativeReceiptObj.safeParse({ personId: '5', year: 2026, advantageCents: -5 }).success).toBe(false);
  });

  it('advantageDescription accepts 500 characters, rejects 501, and is trimmed', () => {
    const withDescription = (advantageDescription: string): boolean =>
      IssueReceiptObj.safeParse({ donationId: '5', advantageDescription }).success;
    expect(withDescription('x'.repeat(500))).toBe(true);
    expect(withDescription('x'.repeat(501))).toBe(false);
    expect(IssueReceiptObj.parse({ donationId: '5', advantageDescription: '  dinner ' }).advantageDescription).toBe(
      'dinner',
    );
  });

  it('strips unknown keys, so receipt_number, status and amount_cents cannot be supplied', () => {
    const parsed = IssueReceiptObj.parse({
      donationId: '5',
      receipt_number: 'R-1',
      status: 'issued',
      amount_cents: 99_999_999,
    });
    expect(parsed).toEqual({ donationId: '5' });
  });
});

describe('receipt year', () => {
  it.each([
    [2000, true],
    [2100, true],
    [1999, false],
    [2101, false],
    [2026.5, false],
    ['2026', false],
  ])('year %j -> accepted: %s', (year, expected) => {
    expect(RunYearEndStatementsObj.safeParse({ year }).success).toBe(expected);
  });
});

describe('cancel and reissue reasons (3..500 characters, trimmed)', () => {
  const cancel = (reason: string): boolean => CancelReceiptObj.safeParse({ receiptId: '1', reason }).success;

  it('cancel requires a reason of 3..500 characters after trimming', () => {
    expect(cancel('abc')).toBe(true);
    expect(cancel('x'.repeat(500))).toBe(true);
    expect(cancel('ab')).toBe(false);
    expect(cancel('  ab  ')).toBe(false);
    expect(cancel('x'.repeat(501))).toBe(false);
    expect(CancelReceiptObj.safeParse({ receiptId: '1' }).success).toBe(false);
  });

  it('reissue reason is optional but held to the same limits when given', () => {
    const reissue = (reason?: string): boolean => ReissueReceiptObj.safeParse({ receiptId: '1', reason }).success;
    expect(reissue()).toBe(true);
    expect(reissue('abc')).toBe(true);
    expect(reissue('ab')).toBe(false);
    expect(reissue('x'.repeat(501))).toBe(false);
  });
});

describe('ListReceiptsObj paging', () => {
  it('limit accepts 1..200 whole numbers only', () => {
    const list = (limit: number): boolean => ListReceiptsObj.safeParse({ limit }).success;
    expect(list(1)).toBe(true);
    expect(list(200)).toBe(true);
    expect(list(0)).toBe(false);
    expect(list(201)).toBe(false);
    expect(list(1.5)).toBe(false);
  });

  it('offset rejects negatives and fractions', () => {
    expect(ListReceiptsObj.safeParse({ offset: 0 }).success).toBe(true);
    expect(ListReceiptsObj.safeParse({ offset: -1 }).success).toBe(false);
    expect(ListReceiptsObj.safeParse({ offset: 0.5 }).success).toBe(false);
  });

  // KNOWN DEFECT (no ID; found by the frontend-quality audit) — offset has a minimum but no maximum,
  // unlike every grid query (rowOffsetSchema caps at MAX_ROW_OFFSET, finding M13). A huge offset
  // reaches Postgres as a deep row-by-row scan. Asserts the correct behaviour; expected to fail
  // until fixed. When this starts failing because the code now passes, change it.fails to it.
  it.fails('rejects an offset above MAX_ROW_OFFSET', () => {
    expect(ListReceiptsObj.safeParse({ offset: MAX_ROW_OFFSET + 1 }).success).toBe(false);
  });

  it('kinds must be a non-empty list of known kinds', () => {
    expect(ListReceiptsObj.safeParse({ kinds: [...RECEIPT_KINDS] }).success).toBe(true);
    expect(ListReceiptsObj.safeParse({ kinds: [] }).success).toBe(false);
    expect(ListReceiptsObj.safeParse({ kinds: ['invoice'] }).success).toBe(false);
  });

  it('strips unknown keys such as tenant_id', () => {
    expect(ListReceiptsObj.parse({ limit: 10, tenant_id: '9' })).toEqual({ limit: 10 });
  });
});
