import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { performScheduledDeletions } from './deletions.handlers';

useExclusiveDbLock(DB_TEST_LOCKS.SCHEDULED_DELETIONS);

const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

/**
 * D4:7, S8:OPS-9. The daily job lists what is due and works through it. An account or a workspace
 * that was restored after the list was read was erased all the same.
 */
describe('restored while the daily deletion job runs', () => {
  const db = BaseRepository.dbInstance;
  let tenantId: string;
  let userId: string;

  const past = (): Date => new Date(Date.now() - 1000);

  beforeEach(async () => {
    [tenantId, userId] = [rand(), rand()];
    await db.insertInto('tenants').values({ id: tenantId, name: 'Restored' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `restored-${userId}@example.com`,
        password: 'hash',
        first_name: 'Rae',
        last_name: 'Turning',
        role: 'user',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  /** Runs `restore` after the job read its list and before its next transaction starts. */
  function beforeNextTransaction(restore: () => Promise<unknown>): void {
    const begin = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementationOnce(() => {
      const builder = begin();
      const execute = builder.execute.bind(builder);
      builder.execute = async (callback) => {
        await restore();
        return execute(callback);
      };
      return builder;
    });
  }

  const user = () => db.selectFrom('authusers').selectAll().where('id', '=', userId).executeTakeFirst();

  it('keeps the account', async () => {
    await db.updateTable('authusers').set({ deletion_scheduled_at: past() }).where('id', '=', userId).execute();
    beforeNextTransaction(() =>
      db.updateTable('authusers').set({ deletion_scheduled_at: null }).where('id', '=', userId).execute(),
    );

    await performScheduledDeletions(db);

    expect(await user()).toMatchObject({ deleted_at: null, email: `restored-${userId}@example.com` });
  });

  it('keeps the workspace', async () => {
    await db.updateTable('tenants').set({ deletion_scheduled_at: past() }).where('id', '=', tenantId).execute();
    beforeNextTransaction(() =>
      db.updateTable('tenants').set({ deletion_scheduled_at: null }).where('id', '=', tenantId).execute(),
    );

    await performScheduledDeletions(db);

    expect(await db.selectFrom('tenants').select('id').where('id', '=', tenantId).executeTakeFirst()).toBeDefined();
    expect(await user()).toBeDefined();
  });
});
