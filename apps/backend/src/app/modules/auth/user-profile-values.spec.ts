import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { hashToken } from '../../lib/token-hash';
import { ActivityRouter } from '../activity/trpc.router';
import { AuthController } from './controller';
import { AuthRouter } from './trpc.router';

/** Values that the invitation form, the product tour and the photo upload write, read back where they are used. */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);
/** The size of the connection pool in base.repo.ts. */
const POOL_SIZE = 12;

describe('user record: invitation, tour progress and photo', () => {
  let tenantId: string;
  let ownerId: string;
  let ctx: any;

  const addUser = (id: string): Promise<unknown> =>
    db
      .insertInto('authusers')
      .values({
        id,
        tenant_id: tenantId,
        email: `profile-values-${id}@example.com`,
        password: 'x',
        first_name: 'Olive',
        last_name: 'Owner',
        role: 'owner',
        verified: true,
        createdby_id: id,
        updatedby_id: id,
      })
      .execute();

  beforeEach(async () => {
    tenantId = rand();
    ownerId = rand();
    const sessionId = `profile-values-${tenantId}`;
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Profile values', subscription_plan: 'movement' })
      .execute();
    await addUser(ownerId);
    const by = { tenant_id: tenantId, createdby_id: ownerId, updatedby_id: ownerId };
    await db
      .insertInto('profiles')
      .values({ ...by, id: ownerId, auth_id: ownerId })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...by, admin_id: ownerId, name: 'Office' })
      .execute();
    await db
      .insertInto('sessions')
      .values({ session_id: hashToken(sessionId), user_id: ownerId, tenant_id: tenantId, ip_address: '127.0.0.1' })
      .execute();
    ctx = { auth: { tenant_id: tenantId, user_id: ownerId, session_id: sessionId, name: 'Olive Owner' } };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['background_jobs', 'user_activity', 'sessions', 'profiles', 'files', 'campaigns']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  // REVIEW12 C2:ADMIN-6
  describe('an invited user', () => {
    async function invite(last_name?: string): Promise<string> {
      const invited = await AuthRouter.createCaller(ctx).invite({
        email: `profile-values-${rand()}@example.com`,
        first_name: 'Dana',
        last_name,
        role: 'user',
      });
      return String(invited.id);
    }

    it('control: has the last name of the invitation on the Users page', async () => {
      const id = await invite('Reyes');
      const users: any = await AuthRouter.createCaller(ctx).getAllWithCounts();
      expect(users.rows.find((u: any) => String(u.id) === id)?.last_name).toBe('Reyes');
    });

    it('has the last name of the invitation in the activity log', async () => {
      const id = await invite('Reyes');
      await db
        .insertInto('user_activity')
        .values({
          tenant_id: tenantId,
          user_id: id,
          activity: 'create',
          entity: 'persons',
          quantity: 1,
          createdby_id: id,
          updatedby_id: id,
        })
        .execute();
      const feed: any = await ActivityRouter.createCaller(ctx).getFeed({ userId: id } as any);
      expect(feed.rows.find((r: any) => r.first_name === 'Dana')?.last_name).toBe('Reyes');
    });

    it('can be invited without a last name', async () => {
      const id = await invite();
      const row = await db.selectFrom('authusers').select('last_name').where('id', '=', id).executeTakeFirst();
      expect(row.last_name).toBeNull();
    });
  });

  // REVIEW12 C2:ADMIN-7
  describe('tour progress', () => {
    const STARTED = '2026-12-01T10:00:00.000Z';

    it('control: values saved in one call are read back', async () => {
      const caller = AuthRouter.createCaller(ctx);
      await caller.setTourState({ startedAt: STARTED, lastStep: 0 });
      expect(await caller.getTourState()).toMatchObject({ startedAt: STARTED, lastStep: 0 });
    });

    it('saving the step keeps the record that the tour was started', async () => {
      const caller = AuthRouter.createCaller(ctx);
      await caller.setTourState({ startedAt: STARTED });
      // What TourService.next() sends.
      await caller.setTourState({ lastStep: 1 });
      expect(await caller.getTourState()).toMatchObject({ startedAt: STARTED, lastStep: 1 });
    });

    it('starting it again keeps the step, and null clears a field', async () => {
      const caller = AuthRouter.createCaller(ctx);
      await caller.setTourState({ lastStep: 3, dismissedAt: STARTED });
      await caller.setTourState({ startedAt: STARTED, dismissedAt: null });
      expect(await caller.getTourState()).toMatchObject({ startedAt: STARTED, lastStep: 3, dismissedAt: null });
    });
  });

  // REVIEW12 P5:A1
  describe('uploading a photo', () => {
    const photo = { dataBase64: Buffer.from('tiny').toString('base64'), mimeType: 'image/png', filename: 'a.png' };
    const authOf = (user_id: string): IAuthKeyPayload => ({ ...ctx.auth, user_id });
    let uploaded: string[];
    let deleted: string[];

    beforeEach(() => {
      uploaded = [];
      deleted = [];
      vi.spyOn(StorageService.prototype, 'upload').mockImplementation(async (key: string) => void uploaded.push(key));
      vi.spyOn(StorageService.prototype, 'delete').mockImplementation(async (key: string) => void deleted.push(key));
    });

    it.each([POOL_SIZE / 2, POOL_SIZE, POOL_SIZE * 2])('works for %i users at the same moment', async (count) => {
      const users = Array.from({ length: count }, () => rand());
      for (const id of users) await addUser(id);
      const controller = new AuthController();
      const results = await Promise.allSettled(users.map((id) => controller.uploadAvatar(authOf(id), photo)));
      expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
      const rows = await db.selectFrom('files').select('id').where('tenant_id', '=', tenantId).execute();
      expect(rows).toHaveLength(count);
    });

    it('control: a saved photo stays in storage', async () => {
      await new AuthController().uploadAvatar(authOf(ownerId), photo);
      expect(uploaded).toHaveLength(1);
      expect(deleted).toEqual([]);
    });

    it('is removed from storage again when it cannot be saved', async () => {
      const nobody = rand();
      await expect(new AuthController().uploadAvatar(authOf(nobody), photo)).rejects.toThrow();
      expect(uploaded).toHaveLength(1);
      expect(deleted).toEqual(uploaded);
    });
  });
});
