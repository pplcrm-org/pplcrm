import { describe, expect, it } from 'vitest';

import {
  CompanionAccessQueryObj,
  CompanionApprovalDecisionObj,
  CompanionJoinAttachObj,
  CompanionJoinStartObj,
  CompanionOrganizerDecisionObj,
  CompanionVerifyConfirmObj,
  CompanionVerifyStartObj,
} from './companion-access.schema';

const TOKEN_MIN = 6;
const TOKEN_MAX = 200;

describe('companion link tokens (min 6, max 200)', () => {
  const schemas = [
    ['CompanionVerifyStartObj', CompanionVerifyStartObj, { kind: 'turf', channel: 'sms' }],
    ['CompanionVerifyConfirmObj', CompanionVerifyConfirmObj, { kind: 'turf', code: '123456' }],
    ['CompanionAccessQueryObj', CompanionAccessQueryObj, { kind: 'turf' }],
  ] as const;

  it.each(schemas)('%s: accepts the boundary lengths and rejects either side', (_name, schema, rest) => {
    const accepts = (len: number): boolean => schema.safeParse({ ...rest, token: 'a'.repeat(len) }).success;
    expect(accepts(TOKEN_MIN)).toBe(true);
    expect(accepts(TOKEN_MAX)).toBe(true);
    expect(accepts(TOKEN_MIN - 1)).toBe(false);
    expect(accepts(TOKEN_MAX + 1)).toBe(false);
  });

  it('CompanionAccessQueryObj: token is optional (kind session uses the device session), kind is an enum', () => {
    expect(CompanionAccessQueryObj.safeParse({ kind: 'session' }).success).toBe(true);
    expect(CompanionAccessQueryObj.safeParse({ kind: 'admin', token: 'abcdef' }).success).toBe(false);
  });

  it.each([CompanionVerifyStartObj, CompanionVerifyConfirmObj])(
    'verify steps refuse kind session (it is already past the gate)',
    (schema) => {
      expect(schema.safeParse({ kind: 'session', token: 'abcdef', channel: 'sms', code: '123456' }).success).toBe(
        false,
      );
    },
  );

  it('CompanionVerifyStartObj: channel must be email or sms', () => {
    expect(CompanionVerifyStartObj.safeParse({ kind: 'join', token: 'abcdef', channel: 'email' }).success).toBe(true);
    expect(CompanionVerifyStartObj.safeParse({ kind: 'join', token: 'abcdef', channel: 'push' }).success).toBe(false);
  });
});

describe('CompanionVerifyConfirmObj code', () => {
  const confirm = (code: unknown): boolean =>
    CompanionVerifyConfirmObj.safeParse({ kind: 'turf', token: 'abcdef', code }).success;

  it.each([
    ['six digits', '123456', true],
    ['six digits with surrounding spaces (trimmed)', ' 123456 ', true],
    ['five digits', '12345', false],
    ['seven digits', '1234567', false],
    ['six letters', 'abcdef', false],
    ['five digits and a letter', '12345a', false],
    ['full-width digits', '１２３４５６', false],
    ['a number rather than a string', 123456, false],
    ['empty', '', false],
  ])('%s -> %s', (_label, code, expected) => {
    expect(confirm(code)).toBe(expected);
  });

  it('outputs the trimmed code and strips unknown keys', () => {
    const parsed = CompanionVerifyConfirmObj.parse({
      kind: 'turf',
      token: 'abcdef',
      code: ' 123456 ',
      session: 'forged',
    });
    expect(parsed).toEqual({ kind: 'turf', token: 'abcdef', code: '123456' });
  });
});

describe('CompanionJoinStartObj', () => {
  const BASE = { code: 'ABCDEFGH', first_name: 'Jordan' };
  const join = (over: Record<string, unknown>): boolean =>
    CompanionJoinStartObj.safeParse({ ...BASE, ...over }).success;

  it('needs exactly one contact: email only or mobile only', () => {
    expect(join({ email: 'jordan@example.org' })).toBe(true);
    expect(join({ mobile: '613-555-0100' })).toBe(true);
    expect(join({})).toBe(false);
    expect(join({ email: 'jordan@example.org', mobile: '613-555-0100' })).toBe(false);
  });

  it('refuses an empty-string email even alongside a mobile (clients must omit the key)', () => {
    expect(join({ email: '', mobile: '613-555-0100' })).toBe(false);
  });

  it.each([
    ['code', 'code', 6, 32, { email: 'jordan@example.org' }],
    ['first_name', 'first_name', 1, 100, { email: 'jordan@example.org' }],
    ['last_name', 'last_name', 0, 100, { email: 'jordan@example.org' }],
    ['mobile', 'mobile', 7, 40, {}],
  ])('%s accepts its limits (%i..%i) and rejects one outside', (_label, field, min, max, extra) => {
    const withLen = (len: number): boolean => join({ ...extra, [field]: '1'.repeat(len) });
    expect(withLen(max)).toBe(true);
    expect(withLen(max + 1)).toBe(false);
    if (min > 0) {
      expect(withLen(min)).toBe(true);
      expect(withLen(min - 1)).toBe(false);
    }
  });

  it('rejects an over-long email and a malformed one', () => {
    expect(join({ email: `${'a'.repeat(190)}@example.org` })).toBe(false);
    expect(join({ email: 'jordan-at-example.org' })).toBe(false);
  });

  it('trims every text field in the output and strips unknown keys', () => {
    const parsed = CompanionJoinStartObj.parse({
      code: '  ABCDEFGH ',
      first_name: ' Jordan ',
      email: ' jordan@example.org ',
      status: 'approved',
      volunteer_id: '7',
    });
    expect(parsed).toEqual({ code: 'ABCDEFGH', first_name: 'Jordan', email: 'jordan@example.org' });
  });
});

describe('approval and organizer decisions', () => {
  it.each([CompanionApprovalDecisionObj, CompanionOrganizerDecisionObj])(
    'decision is approve or decline only',
    (schema) => {
      const base = { volunteer_id: '7' };
      expect(schema.safeParse({ ...base, decision: 'approve' }).success).toBe(true);
      expect(schema.safeParse({ ...base, decision: 'decline' }).success).toBe(true);
      expect(schema.safeParse({ ...base, decision: 'revoke' }).success).toBe(false);
      expect(schema.safeParse(base).success).toBe(false);
    },
  );

  it('organizer decision: volunteer_id is 1..40 characters after trimming', () => {
    const decide = (volunteer_id: string): boolean =>
      CompanionOrganizerDecisionObj.safeParse({ volunteer_id, decision: 'approve' }).success;
    expect(decide('1')).toBe(true);
    expect(decide('x'.repeat(40))).toBe(true);
    expect(decide('x'.repeat(41))).toBe(false);
    expect(decide('')).toBe(false);
    expect(decide('   ')).toBe(false);
  });

  it('approval decision strips unknown keys', () => {
    expect(CompanionApprovalDecisionObj.parse({ decision: 'approve', volunteer_id: '7' })).toEqual({
      decision: 'approve',
    });
  });

  it('join attach: code 6..32 characters, trimmed', () => {
    const attach = (code: string): boolean => CompanionJoinAttachObj.safeParse({ code }).success;
    expect(attach('a'.repeat(6))).toBe(true);
    expect(attach('a'.repeat(32))).toBe(true);
    expect(attach('a'.repeat(5))).toBe(false);
    expect(attach('a'.repeat(33))).toBe(false);
    expect(CompanionJoinAttachObj.parse({ code: ' ABCDEFGH ' })).toEqual({ code: 'ABCDEFGH' });
  });
});
