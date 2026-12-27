import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { ActivityController } from './controller';
import { ActivityRepo } from './repositories/activity.repo';

const db = BaseRepository.dbInstance;
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const fixtures: any = db;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);
const DAY_MS = 24 * 60 * 60 * 1000;

/** The nightly deletion of activity older than the 90 days that the Activity page promises. */
describe('deleting old activity', () => {
  let tenantIds: string[];

  beforeEach(async () => {
    tenantIds = [rand(), rand()];
    for (const tenant_id of tenantIds) {
      const user_id = rand();
      const by = { tenant_id, createdby_id: user_id, updatedby_id: user_id };
      await fixtures.insertInto('tenants').values({ id: tenant_id, name: 'Retention' }).execute();
      await fixtures
        .insertInto('authusers')
        .values({ ...by, id: user_id, email: `old-${user_id}@example.com`, password: 'x', first_name: 'Sam' })
        .execute();
      await fixtures
        .insertInto('user_activity')
        .values(
          [91, 89].map((days) => ({
            ...by,
            user_id,
            activity: `${days} days old`,
            entity: 'persons',
            created_at: new Date(Date.now() - days * DAY_MS),
          })),
        )
        .execute();
    }
    vi.spyOn(ActivityRepo.prototype, 'findAllTenantIds').mockResolvedValue(tenantIds.map((id) => ({ id })));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['user_activity', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', 'in', tenantIds).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', tenantIds).execute();
  });

  const left = async (tenantId: string | undefined): Promise<string[]> => {
    const rows = await db
      .selectFrom('user_activity')
      .select('activity')
      .where('tenant_id', '=', tenantId ?? '')
      .execute();
    return rows.map((row) => row.activity);
  };

  it('deletes it in every workspace and keeps the rest', async () => {
    await new ActivityController().deleteOldActivities();
    for (const id of tenantIds) expect(await left(id)).toEqual(['89 days old']);
  });

  it('deletes it in the other workspaces when one workspace fails', async () => {
    vi.spyOn(ActivityRepo.prototype, 'deleteCreatedBefore').mockRejectedValueOnce(new Error('statement timeout'));
    await new ActivityController().deleteOldActivities().catch(() => undefined);
    expect(await left(tenantIds[1])).toEqual(['89 days old']);
  });

  it('reports the failure, so that the job is tried again, after it has visited every workspace', async () => {
    vi.spyOn(ActivityRepo.prototype, 'deleteCreatedBefore').mockRejectedValueOnce(new Error('statement timeout'));
    await expect(new ActivityController().deleteOldActivities()).rejects.toThrow(
      `Deleting old activity failed for 1 workspace(s): ${tenantIds[0]}`,
    );
    expect(await left(tenantIds[1])).toEqual(['89 days old']);
  });
});
