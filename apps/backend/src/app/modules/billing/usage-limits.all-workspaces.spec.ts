import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { onlyWorkspaces } from '../../lib/test-utils/only-workspaces';
import { logger } from '../../logger';
import { checkAllUsageLimits, getPlanLimits } from './usage-limits';

const db = BaseRepository.dbInstance;
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const fixtures: any = db;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);

/** The daily check that warns the administrators of a workspace that has used up a limit of its plan. */
describe('checkAllUsageLimits', () => {
  const tenantIds: string[] = [];

  /** A free workspace with one administrator and more stored files than the plan allows. */
  const addWorkspaceOverStorage = async (): Promise<string> => {
    const tenantId = rand();
    const userId = rand();
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await fixtures
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Limits', subscription_plan: 'free', subscription_status: 'active' })
      .execute();
    tenantIds.push(tenantId);
    await fixtures
      .insertInto('authusers')
      .values({
        ...by,
        id: userId,
        email: `limits-${userId}@example.com`,
        password: 'x',
        first_name: 'Alex',
        role: 'admin',
        verified: true,
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
    await fixtures
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'large.pdf',
        storage_key: `limits/${rand()}`,
        mime_type: 'application/pdf',
        size_bytes: String(getPlanLimits('free', 1).storageBytes + 1),
      })
      .execute();
    return tenantId;
  };

  const warnedWorkspaces = async (): Promise<string[]> => {
    const jobs = await db
      .selectFrom('background_jobs')
      .select(['tenant_id', 'payload'])
      .where('tenant_id', 'in', tenantIds)
      .execute();
    return jobs
      .filter(({ payload }) => JSON.stringify(payload).includes('send-transactional-email'))
      .map((job) => String(job.tenant_id));
  };

  beforeEach(() => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', 'in', tenantIds).execute();
    for (const table of ['background_jobs', 'settings', 'files', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', 'in', tenantIds).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', tenantIds.splice(0)).execute();
  });

  it('warns every other workspace that is over a limit when one could not be checked, then fails', async () => {
    const before = await addWorkspaceOverStorage();
    const broken = await addWorkspaceOverStorage();
    const after = await addWorkspaceOverStorage();
    // The stored list of warnings already sent cannot be read, so the check of this workspace throws.
    await fixtures
      .insertInto('settings')
      .values({
        tenant_id: broken,
        key: 'billing.limit_alerts_sent',
        value: JSON.stringify('{not json'),
      })
      .execute();

    await expect(checkAllUsageLimits(onlyWorkspaces(db, tenantIds))).rejects.toThrow(
      `The usage check failed for 1 workspace(s): ${broken}`,
    );

    expect((await warnedWorkspaces()).sort()).toEqual([before, after].sort());
  });
});
