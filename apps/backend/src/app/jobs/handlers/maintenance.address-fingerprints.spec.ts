import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { onlyWorkspaces } from '../../lib/test-utils/only-workspaces';
import { logger } from '../../logger';
import { DuplicateMaintenanceService } from '../../modules/persons/services/duplicate-maintenance.service';
import { handleRecomputeAddressFingerprints } from './maintenance.handlers';

vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(),
}));

/**
 * The job that brings the address keys up to date after the rules for comparing addresses changed. Two
 * households at one address are only offered for merging when their keys are equal.
 */
const db = BaseRepository.dbInstance;
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const fixtures: any = db;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);
/** The number of households the job reads at a time. */
const PAGE_SIZE = 1000;

describe('handleRecomputeAddressFingerprints', () => {
  let tenantIds: string[];

  /** A workspace with one user, who has the same id, whose households have an address and a key from older rules. */
  const addWorkspace = async (households: number): Promise<string> => {
    const id = rand();
    await fixtures.insertInto('tenants').values({ id, name: 'Address keys' }).execute();
    tenantIds.push(id);
    await fixtures
      .insertInto('authusers')
      .values({
        id,
        tenant_id: id,
        email: `address-${id}@example.com`,
        password: 'x',
        first_name: 'Sam',
        verified: true,
        createdby_id: id,
        updatedby_id: id,
      })
      .execute();
    await sql`
      INSERT INTO households (tenant_id, street_num, street1, city, address_fp_street, address_fp_full,
        createdby_id, updatedby_id)
      SELECT ${id}, g::text, 'Main Street', 'Testville', 'old', 'old', ${id}, ${id}
      FROM generate_series(1, ${households}::int) g`.execute(db);
    return id;
  };

  const outdated = async (tenantId: string): Promise<number> => {
    const { left } = await db
      .selectFrom('households')
      .select(({ fn }) => fn.countAll<string>().as('left'))
      .where('tenant_id', '=', tenantId)
      .where((eb) => eb.or([eb('address_fp_street', '=', 'old'), eb('address_fp_full', '=', 'old')]))
      .executeTakeFirstOrThrow();
    return Number(left);
  };

  const flaggedHouseholds = async (tenantId: string): Promise<string[]> => {
    const rows = await db
      .selectFrom('potential_duplicates')
      .select('household_id')
      .where('tenant_id', '=', tenantId)
      .execute();
    return rows.map((row) => String(row.household_id)).sort();
  };

  beforeEach(() => {
    tenantIds = [];
    vi.mocked(scheduleNextRun).mockClear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['potential_duplicates', 'households', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', 'in', tenantIds).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', tenantIds).execute();
  });

  it('updates every household of a workspace that has more than one page of them', async () => {
    const tenantId = await addWorkspace(PAGE_SIZE + 2);
    vi.spyOn(DuplicateMaintenanceService.prototype, 'recomputeAllDuplicates').mockResolvedValue(undefined);

    await handleRecomputeAddressFingerprints({ type: 'recompute_address_fingerprints', tenant_id: tenantId }, db);

    expect(await outdated(tenantId)).toBe(0);
  });

  it('works on the asked workspace only, offers its equal addresses for merging, and plans no next run', async () => {
    const asked = await addWorkspace(1);
    const other = await addWorkspace(1);
    const same = await fixtures
      .insertInto('households')
      .values(
        ['12 Oak Ave', '12 Oak Avenue'].map((street1) => ({
          tenant_id: asked,
          street1,
          city: 'Testville',
          address_fp_street: street1,
          address_fp_full: street1,
          createdby_id: asked,
          updatedby_id: asked,
        })),
      )
      .returning('id')
      .execute();

    await handleRecomputeAddressFingerprints({ type: 'recompute_address_fingerprints', tenant_id: asked }, db);

    expect(await flaggedHouseholds(asked)).toEqual(same.map((row: { id: string }) => String(row.id)).sort());
    expect(await outdated(asked)).toBe(0);
    expect(await outdated(other)).toBe(1);
    expect(scheduleNextRun).not.toHaveBeenCalled();
  });

  it('visits every workspace in the nightly run, also after one of them failed, then ends as failed', async () => {
    const workspaces = [await addWorkspace(1), await addWorkspace(1), await addWorkspace(1)];
    const recompute = vi
      .spyOn(DuplicateMaintenanceService.prototype, 'recomputeAllDuplicates')
      .mockResolvedValue(undefined)
      .mockRejectedValueOnce(new Error('statement timeout'));
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    await expect(
      handleRecomputeAddressFingerprints({ type: 'recompute_address_fingerprints' }, onlyWorkspaces(db, workspaces)),
    ).rejects.toThrow(/^Recomputing the address fingerprints failed for 1 workspace\(s\): \d+$/);

    expect(recompute.mock.calls.map(([tenantId]) => tenantId).sort()).toEqual([...workspaces].sort());
    expect(scheduleNextRun).toHaveBeenCalledTimes(1);
  });
});
