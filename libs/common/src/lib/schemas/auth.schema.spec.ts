import { describe, expect, it } from 'vitest';

import { AUTH_ROLES } from '../auth';
import {
  InviteAuthUserObj,
  NotificationPreferencesObj,
  ProfilePreferencesObj,
  TourStateObj,
  TourStatePatchObj,
  UpdateAuthUserObj,
  Verify2FAObj,
} from './auth.schema';
import { PHONE_MAX_LENGTH } from './core.schema';

const INVITE = { email: 'new.user@example.org', first_name: 'Ada' };

describe('InviteAuthUserObj', () => {
  it.each(AUTH_ROLES)('accepts the real role %s', (role) => {
    expect(InviteAuthUserObj.safeParse({ ...INVITE, role }).success).toBe(true);
  });

  it.each(['editor', 'superadmin', 'Admin', '', 'root'])('rejects the role %j', (role) => {
    expect(InviteAuthUserObj.safeParse({ ...INVITE, role }).success).toBe(false);
  });

  it('allows the role to be null or absent (server default applies)', () => {
    expect(InviteAuthUserObj.safeParse({ ...INVITE, role: null }).success).toBe(true);
    expect(InviteAuthUserObj.safeParse(INVITE).success).toBe(true);
  });

  it('trims the email and name, and rejects a malformed or over-long email', () => {
    const parsed = InviteAuthUserObj.parse({ email: '  new.user@example.org ', first_name: '  Ada ' });
    expect(parsed.email).toBe('new.user@example.org');
    expect(parsed.first_name).toBe('Ada');
    expect(InviteAuthUserObj.safeParse({ ...INVITE, email: 'not-an-email' }).success).toBe(false);
    expect(InviteAuthUserObj.safeParse({ ...INVITE, email: `${'a'.repeat(320)}@example.org` }).success).toBe(false);
  });

  it.each(['first_name', 'last_name'])('%s accepts 100 characters and rejects 101', (field) => {
    expect(InviteAuthUserObj.safeParse({ ...INVITE, [field]: 'x'.repeat(100) }).success).toBe(true);
    expect(InviteAuthUserObj.safeParse({ ...INVITE, [field]: 'x'.repeat(101) }).success).toBe(false);
  });

  it('requires a first name that is not only whitespace', () => {
    expect(InviteAuthUserObj.safeParse({ ...INVITE, first_name: '   ' }).success).toBe(false);
  });

  it('strips unknown keys, so a client cannot smuggle tenant_id, id or verified', () => {
    const parsed = InviteAuthUserObj.parse({ ...INVITE, tenant_id: '999', id: '1', verified: true, is_owner: true });
    expect(parsed).toEqual({ ...INVITE });
  });
});

describe('campaign_id on invite and update', () => {
  const HUGE_ID = '9'.repeat(100_000);

  // campaign_id was a bare z.string(), so any text of any length was accepted.
  it('rejects a 100,000-character campaign_id on invite', () => {
    expect(InviteAuthUserObj.safeParse({ ...INVITE, campaign_id: HUGE_ID }).success).toBe(false);
  });

  it('rejects text that is not a database id, on invite and on update', () => {
    expect(InviteAuthUserObj.safeParse({ ...INVITE, campaign_id: 'abc' }).success).toBe(false);
    expect(UpdateAuthUserObj.safeParse({ campaign_id: 'abc' }).success).toBe(false);
    expect(UpdateAuthUserObj.safeParse({ campaign_id: HUGE_ID }).success).toBe(false);
  });

  it('accepts a normal id, null, and absence', () => {
    expect(InviteAuthUserObj.safeParse({ ...INVITE, campaign_id: '12' }).success).toBe(true);
    expect(InviteAuthUserObj.safeParse({ ...INVITE, campaign_id: null }).success).toBe(true);
    expect(UpdateAuthUserObj.safeParse({ campaign_id: '12' }).success).toBe(true);
  });
});

describe('UpdateAuthUserObj', () => {
  it('accepts an empty update (every field optional)', () => {
    expect(UpdateAuthUserObj.safeParse({}).success).toBe(true);
  });

  it('mobile accepts the shared phone limit and rejects one character more', () => {
    expect(UpdateAuthUserObj.safeParse({ mobile: '1'.repeat(PHONE_MAX_LENGTH) }).success).toBe(true);
    expect(UpdateAuthUserObj.safeParse({ mobile: '1'.repeat(PHONE_MAX_LENGTH + 1) }).success).toBe(false);
  });

  it('rejects an unknown role', () => {
    expect(UpdateAuthUserObj.safeParse({ role: 'editor' }).success).toBe(false);
  });

  it('strips unknown keys, so id, tenant_id and password_hash never reach the output', () => {
    const parsed = UpdateAuthUserObj.parse({ first_name: 'Ada', id: '1', tenant_id: '9', password_hash: 'x' });
    expect(parsed).toEqual({ first_name: 'Ada' });
  });

  // The schema itself lets a caller send these two security-relevant flags; whether a given caller
  // may is decided by AuthController.updateUser, not here: `verified` can never be changed through
  // it, and `two_factor_enabled` only on the caller's own account (finding AUTH-1, tested in
  // controller.owner-protection.spec.ts). Pinned so removing either key is a visible change.
  it('lets verified and two_factor_enabled through (the controller must restrict them)', () => {
    expect(UpdateAuthUserObj.parse({ verified: true, two_factor_enabled: false })).toEqual({
      verified: true,
      two_factor_enabled: false,
    });
  });
});

describe('Verify2FAObj', () => {
  const base = { email: 'new.user@example.org' };

  it('accepts a 6-character code and rejects 5 and 7', () => {
    expect(Verify2FAObj.safeParse({ ...base, code: '123456' }).success).toBe(true);
    expect(Verify2FAObj.safeParse({ ...base, code: '12345' }).success).toBe(false);
    expect(Verify2FAObj.safeParse({ ...base, code: '1234567' }).success).toBe(false);
  });

  it('rejects a numeric code (it must be a string)', () => {
    expect(Verify2FAObj.safeParse({ ...base, code: 123456 }).success).toBe(false);
  });

  it('strips unknown keys', () => {
    expect(Verify2FAObj.parse({ ...base, code: '123456', isAdmin: true })).toEqual({ ...base, code: '123456' });
  });
});

describe('notification and profile preference schemas', () => {
  it('NotificationPreferencesObj defaults every key to true and strips unknown keys', () => {
    const parsed = NotificationPreferencesObj.parse({ surprise: 1 });
    expect(Object.values(parsed).every((v) => v === true)).toBe(true);
    expect(parsed).not.toHaveProperty('surprise');
  });

  it('NotificationPreferencesObj rejects a non-boolean value', () => {
    expect(NotificationPreferencesObj.safeParse({ task_due: 'yes' }).success).toBe(false);
  });

  // `.catchall(z.unknown())` is declared on purpose so older preference rows survive; it also
  // means this schema does NOT strip unknown keys.
  it('ProfilePreferencesObj keeps unknown keys (catchall) but still validates the known ones', () => {
    expect(ProfilePreferencesObj.parse({ legacy_flag: { a: 1 } })).toEqual({ legacy_flag: { a: 1 } });
    expect(ProfilePreferencesObj.safeParse({ active_campaign_id: 5 }).success).toBe(false);
  });

  // B1:3: the change was read with the defaults of the stored state, which erased the fields it left out.
  it('TourStatePatchObj keeps only the fields that were sent', () => {
    expect(TourStatePatchObj.parse({ lastStep: 2 })).toEqual({ lastStep: 2 });
    expect(TourStatePatchObj.parse({ dismissedAt: null })).toEqual({ dismissedAt: null });
    expect(TourStatePatchObj.safeParse({ lastStep: -1 }).success).toBe(false);
  });

  it('TourStateObj accepts non-negative whole steps only', () => {
    expect(TourStateObj.safeParse({ lastStep: 0 }).success).toBe(true);
    expect(TourStateObj.safeParse({ lastStep: -1 }).success).toBe(false);
    expect(TourStateObj.safeParse({ lastStep: 1.5 }).success).toBe(false);
    expect(TourStateObj.parse({})).toEqual({ lastStep: 0, startedAt: null, completedAt: null, dismissedAt: null });
  });
});
