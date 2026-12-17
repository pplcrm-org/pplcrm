import { describe, expect, it } from 'vitest';

import {
  AddJoinCodeObj,
  JOIN_CODE_ALPHABET,
  JOIN_CODE_LENGTH,
  JOIN_CODE_STATUSES,
  UpdateJoinCodeObj,
} from './join-codes.schema';

const MAX_USES_CAP = 10_000;
const LABEL_MAX = 120;
const EXPIRES_MAX = 40;

describe.each([
  ['AddJoinCodeObj', AddJoinCodeObj],
  ['UpdateJoinCodeObj', UpdateJoinCodeObj],
])('%s shared fields', (_name, schema) => {
  it('accepts an empty body', () => {
    expect(schema.safeParse({}).success).toBe(true);
  });

  it(`label accepts ${LABEL_MAX} characters, rejects one more, trims, and allows null`, () => {
    expect(schema.safeParse({ label: 'x'.repeat(LABEL_MAX) }).success).toBe(true);
    expect(schema.safeParse({ label: 'x'.repeat(LABEL_MAX + 1) }).success).toBe(false);
    expect(schema.parse({ label: '  Saturday launch ' })).toEqual({ label: 'Saturday launch' });
    expect(schema.safeParse({ label: null }).success).toBe(true);
  });

  it.each([
    ['1', true],
    [String(MAX_USES_CAP), true],
    ['0', false],
    ['-1', false],
    [String(MAX_USES_CAP + 1), false],
    ['1.5', false],
    ['NaN', false],
  ])('max_uses %s -> accepted: %s', (raw, expected) => {
    expect(schema.safeParse({ max_uses: Number(raw) }).success).toBe(expected);
  });

  it('max_uses allows null (unlimited) and rejects a numeric string', () => {
    expect(schema.safeParse({ max_uses: null }).success).toBe(true);
    expect(schema.safeParse({ max_uses: '5' }).success).toBe(false);
  });

  it(`expires_at is capped at ${EXPIRES_MAX} characters`, () => {
    expect(schema.safeParse({ expires_at: '2026-12-31T23:59:59.000Z' }).success).toBe(true);
    expect(schema.safeParse({ expires_at: 'x'.repeat(EXPIRES_MAX + 1) }).success).toBe(false);
  });

  it('strips unknown keys, so code, use_count, tenant_id and created_by cannot be set by a client', () => {
    const parsed = schema.parse({ label: 'x', code: 'AAAAAAAA', use_count: 99, tenant_id: '9', created_by: '1' });
    expect(parsed).toEqual({ label: 'x' });
  });
});

describe('AddJoinCodeObj ids', () => {
  it.each([
    ['campaign_id', '12', true],
    ['campaign_id', '', true],
    ['campaign_id', null, true],
    ['campaign_id', 'abc', false],
    ['turf_id', '7', true],
    ['turf_id', '', true],
    ['turf_id', '7; DROP', false],
    ['turf_id', 7, false],
  ])('%s %j -> accepted: %s', (field, value, expected) => {
    expect(AddJoinCodeObj.safeParse({ [field]: value }).success).toBe(expected);
  });
});

describe('UpdateJoinCodeObj status', () => {
  it.each(JOIN_CODE_STATUSES)('accepts %s', (status) => {
    expect(UpdateJoinCodeObj.safeParse({ status }).success).toBe(true);
  });

  it('rejects any other status', () => {
    expect(UpdateJoinCodeObj.safeParse({ status: 'deleted' }).success).toBe(false);
  });

  it('has no turf_id or campaign_id: a code cannot be re-pointed after creation', () => {
    expect(UpdateJoinCodeObj.parse({ turf_id: '7', campaign_id: '2' })).toEqual({});
  });
});

describe('join code alphabet', () => {
  it('is typed by people, so it leaves out 0, O, 1 and I', () => {
    for (const ambiguous of ['0', 'O', '1', 'I']) expect(JOIN_CODE_ALPHABET).not.toContain(ambiguous);
    expect(new Set(JOIN_CODE_ALPHABET).size).toBe(JOIN_CODE_ALPHABET.length);
    expect(JOIN_CODE_LENGTH).toBe(8);
  });
});
