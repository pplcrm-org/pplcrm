import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { onlyWorkspaces } from '../../lib/test-utils/only-workspaces';
import { logger } from '../../logger';
import type * as DashboardStatsModule from '../../modules/dashboard/dashboard-stats.service';
import { writeDashboardSnapshot } from '../../modules/dashboard/dashboard-stats.service';
import { handleRefreshDashboardStats } from './dashboard-stats.handlers';

vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(),
}));
vi.mock('../../modules/dashboard/dashboard-stats.service', async (importOriginal) => {
  const actual = await importOriginal<typeof DashboardStatsModule>();
  return { ...actual, writeDashboardSnapshot: vi.fn(actual.writeDashboardSnapshot) };
});

const db = BaseRepository.dbInstance;
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const fixtures: any = db;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);

const NO_WORKSPACE = '0';

/** The nightly job behind the numbers on every workspace's dashboard. */
describe('handleRefreshDashboardStats', () => {
  const failing = rand();
  const open = rand();
  const alsoOpen = rand();
  const waiting = rand();
  const leaving = rand();
  const all = [failing, open, alsoOpen, waiting, leaving];

  beforeAll(async () => {
    const values = (id: string, status: string, deletion: Date | null = null) => ({
      id,
      name: 'Nightly statistics',
      approval_status: status,
      deletion_scheduled_at: deletion,
    });
    await fixtures
      .insertInto('tenants')
      .values([
        values(failing, 'approved'),
        values(open, 'approved'),
        values(alsoOpen, 'approved'),
        values(waiting, 'pending'),
        // Far away, so that no deletion job of another spec file takes it.
        values(leaving, 'approved', new Date('2999-01-01T00:00:00Z')),
      ])
      .execute();
  });

  beforeEach(() => {
    vi.mocked(scheduleNextRun).mockClear();
    vi.mocked(writeDashboardSnapshot).mockClear();
  });

  afterAll(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await db.deleteFrom('dashboard_stats_snapshots').where('tenant_id', 'in', all).execute();
    await db.deleteFrom('tenants').where('id', 'in', all).execute();
  });

  it('stores the numbers of every other open workspace when one failed, then ends as failed', async () => {
    const { writeDashboardSnapshot: writeReally } = await vi.importActual<typeof DashboardStatsModule>(
      '../../modules/dashboard/dashboard-stats.service',
    );
    // The first one visited fails, whichever that is.
    let failed: string | undefined;
    vi.mocked(writeDashboardSnapshot).mockImplementation(async (conn, tenantId) => {
      failed ??= tenantId;
      if (tenantId === failed) throw new Error('division by zero');
      await writeReally(conn, tenantId);
    });
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    await expect(handleRefreshDashboardStats(onlyWorkspaces(db, all))).rejects.toThrow(
      /^Refreshing the dashboard statistics failed for 1 workspace\(s\): \d+$/,
    );

    const stored = await db
      .selectFrom('dashboard_stats_snapshots')
      .select('tenant_id')
      .where('tenant_id', 'in', all)
      .execute();
    const expected = [failing, open, alsoOpen].filter((id) => id !== failed);
    expect(expected).toHaveLength(2);
    expect(stored.map((row) => String(row.tenant_id)).sort()).toEqual(expected.sort());
    expect(scheduleNextRun).toHaveBeenCalledTimes(1);
  });

  it('is run again the next night when the list of workspaces cannot be read', async () => {
    const noDatabase = db.withSchema('a_schema_that_does_not_exist');
    await expect(handleRefreshDashboardStats(noDatabase)).rejects.toThrow(/does not exist/);
    expect(scheduleNextRun).toHaveBeenCalledTimes(1);
  });

  // The numbers are stored once per UTC day, so a run that slowly moves past midnight leaves a day out.
  it.each([
    ['2031-03-10T02:41:00.000Z', '2031-03-11T02:30:00.000Z'],
    ['2031-03-10T23:59:00.000Z', '2031-03-11T02:30:00.000Z'],
    ['2031-03-10T00:10:00.000Z', '2031-03-10T02:30:00.000Z'],
    // Started a little early: this night is done.
    ['2031-03-10T02:29:59.000Z', '2031-03-11T02:30:00.000Z'],
    ['2031-12-31T02:30:00.000Z', '2032-01-01T02:30:00.000Z'],
  ])('a run that ends at %s is followed by one at %s', async (now, next) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
    try {
      await handleRefreshDashboardStats(onlyWorkspaces(db, [NO_WORKSPACE]));
    } finally {
      vi.useRealTimers();
    }
    const [, type, delayMs] = vi.mocked(scheduleNextRun).mock.calls[0] ?? [];
    expect(type).toBe('refresh_dashboard_stats');
    expect(new Date(new Date(now).getTime() + Number(delayMs)).toISOString()).toBe(next);
  });
});
