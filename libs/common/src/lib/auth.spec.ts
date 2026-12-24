import { describe, expect, it } from 'vitest';

import {
  AUTH_ROLES,
  DEFAULT_AUTH_ROLE,
  authRoleLabel,
  canChangeAnotherUsersEmail,
  effectiveAuthRole,
  isAuthRole,
  isEmailChangePending,
  isPrivilegedRole,
  signInInputObj,
  signUpInputObj,
} from './auth';

/**
 * Role helpers are the vocabulary every permission check in the backend and the frontend is
 * written in, so the rule that matters most is that they fail closed: a missing, unknown or
 * differently-cased role must never count as privileged.
 */
describe('isPrivilegedRole', () => {
  it.each(['owner', 'admin'])('treats %s as privileged', (role) => {
    expect(isPrivilegedRole(role)).toBe(true);
  });

  it.each([
    ['the working role', 'user'],
    ['the read-only role', 'viewer'],
    ['a null role (the column is nullable)', null],
    ['an absent role', undefined],
    ['an empty string', ''],
    ['a differently-cased role', 'Admin'],
    ['a padded role', ' owner'],
    ['an unknown role', 'superadmin'],
  ])('does not treat %s as privileged', (_label, role) => {
    expect(isPrivilegedRole(role)).toBe(false);
  });
});

/**
 * Finding AUTH-1. Whoever chooses an account's new sign-in email receives its verification link,
 * so this decides who can take an account over. The backend enforces it and the user page locks
 * the email field with it; both must refuse everything except a never-verified, non-privileged
 * account.
 */
describe('canChangeAnotherUsersEmail', () => {
  it.each(['user', 'viewer', null, undefined])('allows an unverified account with the role %s', (role) => {
    expect(canChangeAnotherUsersEmail({ verified: false, role })).toBe(true);
    expect(canChangeAnotherUsersEmail({ verified: false, role, previous_email: null, previous_role: null })).toBe(true);
  });

  it.each(['owner', 'admin', 'user', 'viewer', null])('refuses a verified account with the role %s', (role) => {
    expect(canChangeAnotherUsersEmail({ verified: true, role })).toBe(false);
  });

  it.each(['owner', 'admin'])('refuses an unverified %s (an invited admin or owner)', (role) => {
    expect(canChangeAnotherUsersEmail({ verified: false, role })).toBe(false);
  });

  // The holder's own email change leaves the account unverified with the viewer role and the real
  // role parked. It is not an invitation that was never accepted.
  it.each(['owner', 'admin', 'user', 'viewer', null])(
    'refuses an account whose own email change is pending (parked role %s)',
    (previous_role) => {
      expect(
        canChangeAnotherUsersEmail({
          verified: false,
          role: 'viewer',
          previous_email: 'before@example.org',
          previous_role,
        }),
      ).toBe(false);
    },
  );

  it('refuses a privileged parked role even when no previous email is recorded', () => {
    expect(canChangeAnotherUsersEmail({ verified: false, role: 'viewer', previous_role: 'owner' })).toBe(false);
  });

  it.each([null, undefined])('fails closed when the verified flag is %s', (verified) => {
    expect(canChangeAnotherUsersEmail({ verified, role: 'user' })).toBe(false);
  });
});

describe('isAuthRole', () => {
  it.each(AUTH_ROLES)('accepts the stored role %s', (role) => {
    expect(isAuthRole(role)).toBe(true);
  });

  it.each([null, undefined, '', 'Owner', 'editor', 1, {}, ['owner']])('rejects %j', (role) => {
    expect(isAuthRole(role)).toBe(false);
  });

  it('gives an account with no chosen role the working role, never a privileged one', () => {
    expect(DEFAULT_AUTH_ROLE).toBe('user');
    expect(isPrivilegedRole(DEFAULT_AUTH_ROLE)).toBe(false);
  });
});

describe('authRoleLabel', () => {
  it.each([
    ['owner', 'Owner'],
    ['admin', 'Admin'],
    ['user', 'Editor'],
    ['viewer', 'Viewer'],
  ])('shows the stored role %s as %s', (role, label) => {
    expect(authRoleLabel(role)).toBe(label);
  });

  it('shows an unrecognised role as stored and a missing role as a dash', () => {
    expect(authRoleLabel('legacy')).toBe('legacy');
    expect(authRoleLabel(null)).toBe('—');
    expect(authRoleLabel(undefined)).toBe('—');
    expect(authRoleLabel('')).toBe('—');
  });
});

describe('signInInputObj', () => {
  const VALID = { email: 'ada@example.org', password: 'correct horse' };

  it.each([
    ['exactly 8 characters', 'a'.repeat(8), true],
    ['7 characters', 'a'.repeat(7), false],
    ['exactly 72 characters', 'a'.repeat(72), true],
    ['73 characters', 'a'.repeat(73), false],
  ])('password of %s → accepted: %s', (_label, password, accepted) => {
    expect(signInInputObj.safeParse({ ...VALID, password }).success).toBe(accepted);
  });

  it('rejects a value that is not an email address', () => {
    expect(signInInputObj.safeParse({ ...VALID, email: 'not-an-email' }).success).toBe(false);
  });

  it('drops keys the schema does not declare, so a client cannot smuggle a role or tenant', () => {
    const parsed = signInInputObj.parse({ ...VALID, role: 'owner', tenant_id: '1' });
    expect(parsed).toEqual(VALID);
  });
});

describe('signUpInputObj', () => {
  const BASE = {
    organization: 'Friends of Ada',
    email: 'ada@example.org',
    password: 'correct horse',
    first_name: 'Ada',
  };

  /** The field paths the schema reported an issue on, so a test names WHICH rule refused the input. */
  const issuePaths = (input: Record<string, unknown>): string[] => {
    const result = signUpInputObj.safeParse({ ...BASE, ...input });
    return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
  };

  it('accepts a signup that skipped the optional steps and fills the documented defaults', () => {
    const result = signUpInputObj.safeParse(BASE);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.mode).toBeDefined();
    expect(result.data.data_region).toBeDefined();
    expect(result.data.jurisdiction).toBeUndefined();
  });

  it.each([
    ['password one character short', { password: 'a'.repeat(7) }, 'password'],
    ['password one character long', { password: 'a'.repeat(73) }, 'password'],
    ['email over 100 characters', { email: 'a'.repeat(101) }, 'email'],
    ['first name over 100 characters', { first_name: 'a'.repeat(101) }, 'first_name'],
    ['address over 500 characters', { organization_address: 'a'.repeat(501) }, 'organization_address'],
    ['seat name over 160 characters', { seat_name: 'a'.repeat(161) }, 'seat_name'],
    ['office title over 80 characters', { office_title: 'a'.repeat(81) }, 'office_title'],
    ['an unknown jurisdiction', { jurisdiction: 'mars_federal' }, 'jurisdiction'],
  ])('refuses %s', (_label, input, path) => {
    expect(issuePaths(input)).toContain(path);
  });

  it('accepts the optional text fields at exactly their limits', () => {
    expect(
      issuePaths({
        first_name: 'a'.repeat(100),
        organization_address: 'a'.repeat(500),
        seat_name: 'a'.repeat(160),
        office_title: 'a'.repeat(80),
      }),
    ).toEqual([]);
  });

  describe('office rules', () => {
    it('refuses an at-large seat where that level of government has none (Canadian federal)', () => {
      expect(issuePaths({ jurisdiction: 'ca_federal', seat_type: 'at_large' })).toEqual(['seat_type']);
    });

    it('accepts an at-large seat where they exist (Canadian municipal)', () => {
      expect(issuePaths({ jurisdiction: 'ca_municipal', seat_type: 'at_large' })).toEqual([]);
    });

    it('refuses a seat name on an at-large seat, and ignores a blank one', () => {
      expect(issuePaths({ jurisdiction: 'ca_municipal', seat_type: 'at_large', seat_name: 'Ward 4' })).toEqual([
        'seat_name',
      ]);
      expect(issuePaths({ jurisdiction: 'ca_municipal', seat_type: 'at_large', seat_name: '   ' })).toEqual([]);
    });

    it('refuses a chamber on a statewide (at-large) US state office', () => {
      expect(issuePaths({ jurisdiction: 'us_state', seat_type: 'at_large', chamber: 'upper' })).toEqual(['chamber']);
    });

    it('accepts a chamber on a US state district seat, the only level with two elected chambers', () => {
      expect(issuePaths({ jurisdiction: 'us_state', seat_type: 'district', chamber: 'lower' })).toEqual([]);
    });

    it('refuses a chamber at a level with one elected chamber, including when no jurisdiction was chosen', () => {
      expect(issuePaths({ jurisdiction: 'ca_provincial', chamber: 'upper' })).toEqual(['chamber']);
      expect(issuePaths({ chamber: 'upper' })).toEqual(['chamber']);
    });

    it('checks the region code against the chosen country, after trimming', () => {
      expect(issuePaths({ jurisdiction: 'ca_provincial', office_region: 'ON' })).toEqual([]);
      expect(issuePaths({ jurisdiction: 'ca_provincial', office_region: ' ON ' })).toEqual([]);
      expect(issuePaths({ jurisdiction: 'ca_provincial', office_region: 'OH' })).toEqual(['office_region']);
      expect(issuePaths({ jurisdiction: 'us_state', office_region: 'OH' })).toEqual([]);
      expect(issuePaths({ jurisdiction: 'us_state', office_region: 'ON' })).toEqual(['office_region']);
    });

    it('does not check the region when the jurisdiction has no country list', () => {
      expect(issuePaths({ jurisdiction: 'other', office_region: 'ZZ' })).toEqual([]);
    });

    it('words the unknown-region message for the country it applies to', () => {
      const messageFor = (input: Record<string, unknown>): string => {
        const result = signUpInputObj.safeParse({ ...BASE, ...input });
        return result.success ? '' : (result.error.issues[0]?.message ?? '');
      };
      expect(messageFor({ jurisdiction: 'ca_federal', office_region: 'OH' })).toContain('province or territory');
      expect(messageFor({ jurisdiction: 'us_federal', office_region: 'ON' })).toContain('state');
    });
  });
});

// G1-1: while somebody confirms a new email address of their own, the stored role reads 'viewer'.
describe('effectiveAuthRole and isEmailChangePending', () => {
  it('gives the real role while an email change waits', () => {
    const account = { role: 'viewer', previous_email: 'before@example.com', previous_role: 'owner' };
    expect(isEmailChangePending(account)).toBe(true);
    expect(effectiveAuthRole(account)).toBe('owner');
  });

  it('gives the default role when the real one was never set, like confirming the address does', () => {
    expect(effectiveAuthRole({ role: 'viewer', previous_email: 'before@example.com', previous_role: null })).toBe(
      DEFAULT_AUTH_ROLE,
    );
  });

  it.each([null, undefined, ''])('gives the stored role when no change waits (previous_email %j)', (previous_email) => {
    const account = { role: 'viewer', previous_email, previous_role: 'owner' };
    expect(isEmailChangePending(account)).toBe(false);
    expect(effectiveAuthRole(account)).toBe('viewer');
    expect(effectiveAuthRole({ previous_email })).toBeNull();
  });
});
