import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import type * as reschedule from '../../lib/jobs/reschedule';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { DuplicateMaintenanceService } from '../../modules/persons/services/duplicate-maintenance.service';
import { handleRecomputeAllDuplicates } from './maintenance.handlers';

// The next run is not queued: that row would stay in the queue the other spec files share.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<typeof reschedule>()),
  scheduleNextRun: vi.fn(),
}));

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

/**
 * The nightly duplicate check visits the workspaces that changed since they were last checked
 * (J1:BG-5, D4:10). The rebuild itself is replaced: these tests are about which workspaces get one.
 */
describe('which workspaces the nightly duplicate check visits', () => {
  let tenantId: string;
  let userId: string;
  let audit: { createdby_id: string; updatedby_id: string };
  let householdId: string;
  const completedRuns: string[] = [];

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    householdId = rand();
    audit = { createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Duplicate Check Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `dup-check-${userId}@example.com`,
        password: 'password',
        first_name: 'Dup',
        last_name: 'Check',
        verified: true,
        ...audit,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: userId, tenant_id: tenantId, admin_id: userId, name: 'Office', ...audit })
      .execute();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, campaign_id: userId, ...audit })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['companies', 'persons', 'households', 'campaigns', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
    if (completedRuns.length > 0) {
      await db.deleteFrom('background_jobs').where('id', 'in', completedRuns.splice(0)).execute();
    }
  });

  /** Runs the job and leaves behind what the worker leaves: a completed row with the time it ended. */
  async function runOneNight(): Promise<void> {
    await handleRecomputeAllDuplicates(db);
    const row = await db
      .insertInto('background_jobs')
      .values({
        queue: 'default',
        status: 'completed',
        payload: JSON.stringify({ type: 'recompute_all_duplicates' }),
        updated_at: new Date(),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    completedRuns.push(String(row.id));
  }

  const addPerson = (): Promise<unknown> =>
    db
      .insertInto('persons')
      .values({ tenant_id: tenantId, campaign_id: userId, household_id: householdId, first_name: 'New', ...audit })
      .execute();
  const addCompany = (): Promise<unknown> =>
    db
      .insertInto('companies')
      .values({ tenant_id: tenantId, name: 'New Company', ...audit })
      .execute();
  const editHousehold = (): Promise<unknown> =>
    db.updateTable('households').set({ notes: 'New notes' }).where('id', '=', householdId).execute();

  /** Replaces the rebuild and counts it for this spec's workspace only; other spec files have their own. */
  function countChecks(onCheck: (nth: number) => Promise<void> = async () => undefined): () => number {
    let checks = 0;
    vi.spyOn(DuplicateMaintenanceService.prototype, 'recomputeAllDuplicates').mockImplementation(async (id) => {
      if (id !== tenantId) return;
      checks += 1;
      await onCheck(checks);
    });
    return () => checks;
  }

  const checkedAt = async (): Promise<Date | null> =>
    (
      await db
        .selectFrom('tenants')
        .select('duplicates_checked_at')
        .where('id', '=', tenantId)
        .executeTakeFirstOrThrow()
    ).duplicates_checked_at;

  it('control: a workspace is checked once, and not again while nothing changes', async () => {
    const checks = countChecks();
    await runOneNight();
    await runOneNight();
    expect(checks()).toBe(1);
  });

  it.each([
    ['a person is added', addPerson],
    ['a household is edited', editHousehold],
    ['a company is added', addCompany],
  ])('control: it is checked again after %s', async (_name, change) => {
    const checks = countChecks();
    await runOneNight();
    await change();
    await runOneNight();
    expect(checks()).toBe(2);
  });

  /** A night on which the check of this spec's workspace fails: the job ends with an error. */
  const runFailingNight = (): Promise<void> =>
    expect(runOneNight()).rejects.toThrow(`The duplicate check failed for 1 workspace(s): ${tenantId}`);

  it('ends as failed when the check of a workspace failed, and still plans the next run', async () => {
    countChecks(async () => {
      throw new Error('canceling statement due to statement timeout');
    });
    vi.mocked(scheduleNextRun).mockClear();
    await runFailingNight();
    expect(scheduleNextRun).toHaveBeenCalledTimes(1);
  });

  it('checks a workspace again the next night when its check failed', async () => {
    const checks = countChecks(async (nth) => {
      if (nth === 1) throw new Error('canceling statement due to statement timeout');
    });
    await runFailingNight();
    expect(await checkedAt()).toBeNull();
    await runOneNight();
    expect(checks()).toBe(2);
    expect(await checkedAt()).toBeInstanceOf(Date);
  });

  it('keeps the time of the last good check when a later one fails', async () => {
    const checks = countChecks(async (nth) => {
      if (nth === 2) throw new Error('canceling statement due to statement timeout');
    });
    await runOneNight();
    const good = await checkedAt();
    await addPerson();
    await runFailingNight();
    expect(await checkedAt()).toEqual(good);
    await runOneNight();
    expect(checks()).toBe(3);
  });

  it('checks a workspace again when a person was added while it was being checked', async () => {
    const checks = countChecks(async (nth) => {
      if (nth === 1) await addPerson();
    });
    await runOneNight();
    await runOneNight();
    expect(checks()).toBe(2);
  });
});
