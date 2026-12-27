import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { hashPassword } from '../../lib/password-hash';
import { StorageService } from '../../lib/storage.service';
import { hashToken } from '../../lib/token-hash';
import { NotificationsRouter } from '../notifications/trpc.router';
import { UsersRouter } from '../users/trpc.router';
import { PasskeyController } from './passkey.controller';
import { AuthRouter } from './trpc.router';

/**
 * A Viewer may not change the records of the workspace, but the bell, the passkey question at sign-in,
 * the notification switches, the photo and the tour are offered to every signed-in person for their own
 * account. Each of them has to work for a Viewer, and none of them may reach anything else.
 */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const PASSWORD = 'correct horse battery staple';
const PHOTO = {
  dataBase64: Buffer.from('photo').toString('base64'),
  mimeType: 'image/png',
  filename: 'me.png',
} as const;

interface Person {
  userId: string;
  token: string;
}

describe('the own account of a Viewer', () => {
  let tenantId: string;
  let viewer: Person;
  let colleague: Person;

  async function addPerson(role: 'user' | 'viewer', password: string): Promise<Person> {
    const userId = rand();
    const token = `viewer-own-${rand()}`;
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `viewer-own-${userId}@example.com`,
        password,
        first_name: 'Vera',
        last_name: 'Person',
        verified: true,
        role,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('profiles')
      .values({ id: userId, tenant_id: tenantId, auth_id: userId, createdby_id: userId, updatedby_id: userId })
      .execute();
    await db
      .insertInto('sessions')
      .values({
        id: rand(),
        session_id: hashToken(token),
        user_id: userId,
        tenant_id: tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + 3_600_000),
      })
      .execute();
    return { userId, token };
  }

  const ctx = (who: Person) => ({ auth: { tenant_id: tenantId, user_id: who.userId, session_id: who.token } });
  const account = (who: Person) =>
    db
      .selectFrom('authusers')
      .select(['email', 'first_name', 'last_name', 'role', 'two_factor_enabled', 'passkey_setup_dismissed_at'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', who.userId)
      .executeTakeFirstOrThrow();
  const profile = (who: Person) =>
    db
      .selectFrom('profiles')
      .select(['mobile', 'preferences', 'avatar_file_id'])
      .where('tenant_id', '=', tenantId)
      .where('auth_id', '=', who.userId)
      .executeTakeFirstOrThrow();

  beforeAll(async () => {
    tenantId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Viewer', subscription_plan: 'movement' }).execute();
    const password = await hashPassword(PASSWORD);
    viewer = await addPerson('viewer', password);
    colleague = await addPerson('user', password);
    const by = { tenant_id: tenantId, createdby_id: colleague.userId, updatedby_id: colleague.userId };
    await db
      .insertInto('campaigns')
      .values({ ...by, admin_id: colleague.userId, name: 'Office', kind: 'office' })
      .execute();
  }, 60_000);

  beforeEach(() => {
    vi.spyOn(StorageService.prototype, 'upload').mockResolvedValue(undefined);
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await db.updateTable('profiles').set({ avatar_file_id: null }).where('tenant_id', '=', tenantId).execute();
    for (const table of [
      'notifications',
      'passkeys',
      'files',
      'user_activity',
      'background_jobs',
      'sessions',
      'campaigns',
      'profiles',
      'authusers',
    ] as const)
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  describe('notifications', () => {
    async function notify(who: Person): Promise<string> {
      const row = await db
        .insertInto('notifications')
        .values({
          tenant_id: tenantId,
          user_id: who.userId,
          title: 'Mentioned in a Comment',
          message: 'You were mentioned in a comment',
          type: 'mention',
          link: '/people/1',
          read: false,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    }
    const unread = (who: Person) => NotificationsRouter.createCaller(ctx(who)).getUnreadCount();

    it('marks one, then all of their own as read, and leaves those of a colleague unread', async () => {
      const first = await notify(viewer);
      await notify(viewer);
      const theirs = await notify(colleague);
      const caller = NotificationsRouter.createCaller(ctx(viewer));

      await caller.markRead(first);
      expect(await unread(viewer)).toBe(1);
      await caller.markRead(theirs).catch(() => undefined);
      await caller.markAllRead();
      expect(await unread(viewer)).toBe(0);
      expect(await unread(colleague)).toBe(1);
    });
  });

  describe('passkeys', () => {
    const addPasskey = async (who: Person): Promise<string> => {
      const row = await db
        .insertInto('passkeys')
        .values({
          tenant_id: tenantId,
          user_id: who.userId,
          credential_id: `cred-${rand()}`,
          public_key: 'key',
          device_type: 'singleDevice',
          friendly_name: 'Laptop',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    };
    const names = async (): Promise<(string | null)[]> =>
      (
        await db
          .selectFrom('passkeys')
          .select('friendly_name')
          .where('tenant_id', '=', tenantId)
          .orderBy('id')
          .execute()
      ).map((row) => row.friendly_name);

    beforeEach(async () => {
      await db.deleteFrom('passkeys').where('tenant_id', '=', tenantId).execute();
    });

    it('dismisses the question at sign-in', async () => {
      await expect(AuthRouter.createCaller(ctx(viewer)).dismissPasskeyPrompt()).resolves.toEqual({ success: true });
      expect((await account(viewer)).passkey_setup_dismissed_at).not.toBeNull();
    });

    it('starts adding one with the password, and without it is asked for the password', async () => {
      const caller = AuthRouter.createCaller(ctx(viewer));
      const options = await caller.passkeyRegistrationOptions({ reauth: { method: 'password', password: PASSWORD } });
      expect(options.challenge).toBeTruthy();
      await expect(caller.passkeyRegistrationOptions()).rejects.toThrow('Confirm this change with your password');
    });

    it('finishes adding one: the answer of the browser is checked', async () => {
      const response = {
        id: 'AAAA',
        rawId: 'AAAA',
        type: 'public-key' as const,
        response: { clientDataJSON: 'AAAA', attestationObject: 'AAAA' },
      };
      const failure = await AuthRouter.createCaller(ctx(viewer))
        .verifyPasskeyRegistration({ response })
        .catch((err: Error) => err.message);
      expect(failure).not.toContain('Viewers');
    });

    it('lists their own only, and offers a passkey sign-in to an address that has one', async () => {
      const own = await addPasskey(viewer);
      const offered = async (who: Person) =>
        (await new PasskeyController().checkEmailPasskeys(`viewer-own-${who.userId}@example.com`)).hasPasskeys;
      expect([await offered(viewer), await offered(colleague)]).toEqual([true, false]);

      await addPasskey(colleague);
      const listed = await AuthRouter.createCaller(ctx(viewer)).listPasskeys();
      expect(listed.map((passkey) => String(passkey.id))).toEqual([own]);
    });

    it('renames and deletes their own, and not one of a colleague', async () => {
      const own = await addPasskey(viewer);
      const theirs = await addPasskey(colleague);
      const caller = AuthRouter.createCaller(ctx(viewer));

      await expect(caller.reauthPasskeyOptions({ purpose: 'add-passkey' })).resolves.toHaveProperty('challenge');
      await caller.updatePasskeyName({ id: own, friendlyName: 'Phone' });
      await expect(caller.updatePasskeyName({ id: theirs, friendlyName: 'Mine now' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(await names()).toEqual(['Phone', 'Laptop']);
      await caller.deletePasskey({ id: own });
      await expect(caller.deletePasskey({ id: theirs })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await names()).toEqual(['Laptop']);
    });
  });

  it('adds and removes their photo', async () => {
    const caller = AuthRouter.createCaller(ctx(viewer));
    await caller.uploadAvatar(PHOTO);
    expect((await profile(viewer)).avatar_file_id).not.toBeNull();
    await caller.deleteAvatar();
    expect((await profile(viewer)).avatar_file_id).toBeNull();
  });

  it('keeps their progress in the tour', async () => {
    const caller = AuthRouter.createCaller(ctx(viewer));
    await caller.setTourState({ lastStep: 4 });
    expect((await caller.getTourState()).lastStep).toBe(4);
  });

  describe('their profile', () => {
    const update = (id: string, data: Record<string, unknown>) =>
      UsersRouter.createCaller(ctx(viewer)).updateUserProfile({ id, data } as never);

    it('turns off the emails about mentions', async () => {
      await update(viewer.userId, { notification_preferences: { mention_in_comment: false } });
      expect(JSON.stringify((await profile(viewer)).preferences)).toContain('"mention_in_comment":false');
    });

    it.each([
      ['first name', { first_name: 'Other' }],
      ['last name', { last_name: 'Other' }],
      ['email address', { email: 'other@example.com' }],
      ['mobile number', { mobile: '+16135550123' }],
      ['role', { role: 'admin' }],
      ['two-factor setting', { two_factor_enabled: true }],
      ['campaign', { campaign_id: null }],
    ])('does not change the %s, alone or together with a notification switch', async (_label, change) => {
      const before = [await account(viewer), await profile(viewer)];
      for (const data of [change, { notification_preferences: { task_due: false }, ...change }])
        await expect(update(viewer.userId, data)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect([await account(viewer), await profile(viewer)]).toEqual(before);
    });

    it('does not change the switches of a colleague', async () => {
      const before = await profile(colleague);
      await expect(
        update(colleague.userId, { notification_preferences: { mention_in_comment: false } }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await profile(colleague)).toEqual(before);
    });

    it('cannot be changed through the other procedure that updates a user', async () => {
      await expect(
        AuthRouter.createCaller(ctx(viewer)).update({
          id: viewer.userId,
          data: { notification_preferences: { mention_in_comment: true } },
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });
  });
});
