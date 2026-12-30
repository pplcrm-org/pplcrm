import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { CanvassShiftsRepo } from '../../modules/canvassing/repositories/canvass-shifts.repo';
import { handlePurgeCanvassPings } from './canvass-live.handlers';

vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(),
}));

/**
 * The hourly job that deletes where volunteers have walked. Volunteers are told that their position is kept
 * for the day only, so a workspace that this job does not reach breaks a promise to them.
 *
 * The job visits every workspace with positions. The calls for workspaces of other spec files are left out.
 */
const db = BaseRepository.dbInstance;
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const fixtures: any = db;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);
/** Longer ago than the start of today in every time zone. */
const THREE_DAYS_AGO = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);

describe('handlePurgeCanvassPings', () => {
  let tenantIds: string[];

  /** A workspace with an open shift: one position received three days ago and one received now. */
  const addWorkspace = async (): Promise<string> => {
    const tenantId = rand();
    const userId = rand();
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    const id = async (query: { executeTakeFirstOrThrow: () => Promise<{ id: unknown }> }): Promise<string> =>
      String((await query.executeTakeFirstOrThrow()).id);

    await fixtures.insertInto('tenants').values({ id: tenantId, name: 'Positions' }).execute();
    tenantIds.push(tenantId);
    await fixtures
      .insertInto('authusers')
      .values({ ...by, id: userId, email: `pings-${userId}@example.com`, password: 'x', first_name: 'Sam' })
      .execute();
    const campaign_id = await id(
      fixtures
        .insertInto('campaigns')
        .values({ ...by, admin_id: userId, name: 'Office', kind: 'office' })
        .returning('id'),
    );
    const household_id = await id(
      fixtures
        .insertInto('households')
        .values({ ...by, campaign_id })
        .returning('id'),
    );
    const volunteer_person_id = await id(
      fixtures
        .insertInto('persons')
        .values({ ...by, campaign_id, household_id, first_name: 'Volunteer' })
        .returning('id'),
    );
    const turf_id = await id(
      fixtures
        .insertInto('turfs')
        .values({ ...by, campaign_id, name: 'Turf' })
        .returning('id'),
    );
    const shift_id = await id(
      fixtures
        .insertInto('canvass_shifts')
        .values({ tenant_id: tenantId, turf_id, campaign_id, volunteer_person_id, canvasser_name: 'V' })
        .returning('id'),
    );
    const position = { tenant_id: tenantId, shift_id, turf_id, volunteer_person_id, lat: 43.5, lng: -79.5 };
    await fixtures
      .insertInto('canvass_location_pings')
      .values([
        { ...position, received_at: THREE_DAYS_AGO },
        { ...position, received_at: new Date() },
      ])
      .execute();
    return tenantId;
  };

  const oldPositions = async (tenantId: string): Promise<number> => {
    const rows = await db
      .selectFrom('canvass_location_pings')
      .select('received_at')
      .where('tenant_id', '=', tenantId)
      .execute();
    // The one received today stays in every case.
    expect(rows.some((row) => row.received_at > THREE_DAYS_AGO)).toBe(true);
    return rows.length - 1;
  };

  beforeEach(() => {
    tenantIds = [];
    vi.mocked(scheduleNextRun).mockClear();

    const { clearLastPositionsBefore, closeStale, closeOpenBefore, deletePingsBefore } = CanvassShiftsRepo.prototype;
    vi.spyOn(CanvassShiftsRepo.prototype, 'closeStale').mockImplementation(async function (
      this: CanvassShiftsRepo,
      tenantId,
    ) {
      if (tenantIds.includes(tenantId)) await closeStale.call(this, tenantId);
    });
    vi.spyOn(CanvassShiftsRepo.prototype, 'closeOpenBefore').mockImplementation(async function (
      this: CanvassShiftsRepo,
      input,
    ) {
      if (tenantIds.includes(input.tenant_id)) await closeOpenBefore.call(this, input);
    });
    vi.spyOn(CanvassShiftsRepo.prototype, 'clearLastPositionsBefore').mockImplementation(async function (
      this: CanvassShiftsRepo,
      input,
    ) {
      return tenantIds.includes(input.tenant_id) ? clearLastPositionsBefore.call(this, input) : 0;
    });
    vi.spyOn(CanvassShiftsRepo.prototype, 'deletePingsBefore').mockImplementation(async function (
      this: CanvassShiftsRepo,
      input,
    ) {
      return tenantIds.includes(input.tenant_id) ? deletePingsBefore.call(this, input) : 0;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'canvass_location_pings',
      'canvass_shifts',
      'turfs',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', 'in', tenantIds).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', tenantIds).execute();
  });

  /** Makes the first of this file's workspaces that the job visits fail. Returns that workspace afterwards. */
  const failTheFirstVisited = (): (() => string | undefined) => {
    let failed: string | undefined;
    const through = vi.mocked(CanvassShiftsRepo.prototype.closeStale).getMockImplementation();
    vi.mocked(CanvassShiftsRepo.prototype.closeStale).mockImplementation(async function (
      this: CanvassShiftsRepo,
      tenantId,
    ) {
      if (tenantIds.includes(tenantId)) failed ??= tenantId;
      if (tenantId === failed) throw new Error('statement timeout');
      await through?.call(this, tenantId);
    });
    return () => failed;
  };

  it('deletes the positions of earlier days in every workspace and keeps those of today', async () => {
    const workspaces = [await addWorkspace(), await addWorkspace()];

    await handlePurgeCanvassPings(db);

    for (const id of workspaces) expect(await oldPositions(id)).toBe(0);
    expect(scheduleNextRun).toHaveBeenCalledTimes(1);
  });

  /** Ends the workspace's shift and gives it a last position from `at`. */
  const endShiftLastSeen = async (tenantId: string, at: Date): Promise<void> => {
    await db
      .updateTable('canvass_shifts')
      .set({
        started_at: at,
        last_activity_at: at,
        ended_at: at,
        end_reason: 'finished',
        distance_walked_m: 1200,
        last_lat: 43.5,
        last_lng: -79.5,
        last_accuracy_m: 8,
        last_ping_at: at,
      })
      .where('tenant_id', '=', tenantId)
      .execute();
  };

  const shiftOf = (tenantId: string) =>
    db
      .selectFrom('canvass_shifts')
      .select(['last_lat', 'last_lng', 'last_accuracy_m', 'last_ping_at', 'distance_walked_m'])
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();

  it('blanks the last position on a shift of an earlier day, also when no positions are left to delete', async () => {
    const tenantId = await addWorkspace();
    await endShiftLastSeen(tenantId, THREE_DAYS_AGO);
    // As left by every run before the shift row was covered.
    await db.deleteFrom('canvass_location_pings').where('tenant_id', '=', tenantId).execute();

    await handlePurgeCanvassPings(db);

    expect(await shiftOf(tenantId)).toEqual({
      last_lat: null,
      last_lng: null,
      last_accuracy_m: null,
      last_ping_at: null,
      distance_walked_m: 1200,
    });
  });

  it('keeps the last position on a shift of today', async () => {
    const tenantId = await addWorkspace();
    await endShiftLastSeen(tenantId, new Date());

    await handlePurgeCanvassPings(db);

    expect(await shiftOf(tenantId)).toMatchObject({ last_lat: 43.5, last_lng: -79.5 });
  });

  it('plans the next run when a workspace fails', async () => {
    await addWorkspace();
    failTheFirstVisited();

    // Whether the failure is passed on is not the point here.
    await handlePurgeCanvassPings(db).catch(() => undefined);

    expect(scheduleNextRun).toHaveBeenCalledTimes(1);
  });

  it('deletes the positions in the other workspaces when one workspace fails', async () => {
    const workspaces = [await addWorkspace(), await addWorkspace()];
    const failed = failTheFirstVisited();

    await handlePurgeCanvassPings(db).catch(() => undefined);

    const [other] = workspaces.filter((id) => id !== failed());
    expect(await oldPositions(other ?? '')).toBe(0);
  });

  it('reports the failure, so that the job is tried again, after it has visited every workspace', async () => {
    const workspaces = [await addWorkspace(), await addWorkspace()];
    const failed = failTheFirstVisited();

    await expect(handlePurgeCanvassPings(db)).rejects.toThrow(
      /^Canvass location purge failed for 1 workspace\(s\): \d+$/,
    );

    const [other] = workspaces.filter((id) => id !== failed());
    expect(await oldPositions(other ?? '')).toBe(0);
    expect(await oldPositions(failed() ?? '')).toBe(1);
  });
});
