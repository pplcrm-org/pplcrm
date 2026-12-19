import { describe, expect, it } from 'vitest';

import {
  AddJoinCodeObj,
  JOIN_CODE_ALPHABET,
  JOIN_CODE_LENGTH,
  JOIN_CODE_STATUSES,
  RaiseJoinCodeLimitObj,
  UpdateJoinCodeObj,
  activeJoinLinks,
  joinLinkState,
  joinLinkWarnAt,
  pickJoinLink,
  raisedJoinLinkLimit,
} from './join-codes.schema';
import type { JoinCodeRow } from './join-codes.schema';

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

  it.each([null, 1, 500, 10_000])('drops max_uses %s: only RaiseJoinCodeLimitObj can change a limit', (max_uses) => {
    expect(schema.parse({ max_uses })).toEqual({});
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

describe('RaiseJoinCodeLimitObj', () => {
  it.each([
    [1, true],
    [200, true],
    [500, true],
    [0, false],
    [501, false],
    [1.5, false],
    [null, false],
    [undefined, false],
    ['200', false],
  ])('current_limit %j -> accepted: %s', (current_limit, expected) => {
    expect(RaiseJoinCodeLimitObj.safeParse({ id: '7', current_limit }).success).toBe(expected);
  });

  it('requires an id', () => {
    expect(RaiseJoinCodeLimitObj.safeParse({ id: 'abc', current_limit: 200 }).success).toBe(false);
  });
});

describe('joinLinkState', () => {
  it.each([
    [0, 0, 200, 'open'],
    [159, 159, 200, 'open'],
    [160, 160, 200, 'nearly_full'],
    [199, 599, 200, 'nearly_full'],
    [200, 200, 200, 'full'],
    [200, 600, 200, 'full'],
    [10, 600, 200, 'out_of_requests'],
    [600, 600, 500, 'full'],
    [1, 1, 1, 'full'],
  ])('%i verified, %i requests, limit %i -> %s', (verified_count, use_count, max_uses, expected) => {
    expect(joinLinkState({ verified_count, use_count, max_uses })).toBe(expected);
  });

  it.each([
    [200, 160, 300],
    [300, 240, 400],
    [450, 360, 500],
    [500, 400, 500],
  ])('a limit of %i warns at %i and goes up to %i', (limit, warnAt, next) => {
    expect(joinLinkWarnAt(limit)).toBe(warnAt);
    expect(raisedJoinLinkLimit(limit)).toBe(next);
  });
});

describe('pickJoinLink', () => {
  const NOW = new Date('2026-01-10T00:00:00Z');
  const link = (id: string, over: Partial<JoinCodeRow> = {}): JoinCodeRow => ({
    id,
    code: `CODE${id}`,
    label: null,
    campaign_id: '1',
    campaign_name: null,
    turf_id: null,
    turf_name: null,
    status: 'active',
    expires_at: null,
    max_uses: 200,
    use_count: 0,
    verified_count: 0,
    pending_count: 0,
    created_at: `2026-01-0${id}T00:00:00.000Z`,
    url: '',
    ...over,
  });

  it('takes the newest link that still has room, whatever order they arrive in', () => {
    const rows = [link('1'), link('3', { verified_count: 200 }), link('2'), link('4', { use_count: 600 })];
    expect(pickJoinLink(rows, null, NOW)?.id).toBe('2');
    expect(pickJoinLink([...rows].reverse(), null, NOW)?.id).toBe('2');
  });

  it('takes the newest when every link is full', () => {
    const rows = [link('1', { verified_count: 200 }), link('2', { verified_count: 200 })];
    expect(pickJoinLink(rows, null, NOW)?.id).toBe('2');
  });

  it('ignores links that are turned off, expired or of another scope', () => {
    const rows = [
      link('1', { status: 'revoked' }),
      link('2', { expires_at: '2026-01-09T00:00:00Z' }),
      link('3', { turf_id: '7' }),
    ];
    expect(pickJoinLink(rows, null, NOW)).toBeNull();
    expect(pickJoinLink(rows, '7', NOW)?.id).toBe('3');
  });

  it('breaks a tie on the creation time by id', () => {
    const at = '2026-01-01T00:00:00.000Z';
    const rows = [link('9', { created_at: at }), link('10', { created_at: at })];
    expect(activeJoinLinks(rows, null, NOW).map((r) => r.id)).toEqual(['10', '9']);
  });
});

describe('join code alphabet', () => {
  it('is typed by people, so it leaves out 0, O, 1 and I', () => {
    for (const ambiguous of ['0', 'O', '1', 'I']) expect(JOIN_CODE_ALPHABET).not.toContain(ambiguous);
    expect(new Set(JOIN_CODE_ALPHABET).size).toBe(JOIN_CODE_ALPHABET.length);
    expect(JOIN_CODE_LENGTH).toBe(8);
  });
});
