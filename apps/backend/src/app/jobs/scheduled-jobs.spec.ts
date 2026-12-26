import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The recurring jobs run here inside one workspace (see below), and only a connection for all workspaces may
// store a job that belongs to none. In production they run with such a connection from the start.
vi.mock('../lib/jobs/reschedule', async (importOriginal) => {
  const actual = await importOriginal<typeof Reschedule>();
  return {
    ...actual,
    scheduleNextRun: (...args: Parameters<typeof actual.scheduleNextRun>): Promise<void> =>
      runAcrossTenants(() => actual.scheduleNextRun(...args)),
  };
});

import { BaseRepository } from '../lib/base.repo';
import type { CronJobType } from '../lib/jobs/cron-registry';
import { CRON_JOBS, isCronJobType } from '../lib/jobs/cron-registry';
import { RECURRING_JOB_PRIORITY } from '../lib/jobs/job-claim';
import type * as Reschedule from '../lib/jobs/reschedule';
import { TransactionalEmailService } from '../lib/mail/transactional-mail.service';
import { runAcrossTenants, runWithTenant } from '../lib/tenant-context';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../lib/test-utils/exclusive-db-lock';
import { onlyWorkspaces } from '../lib/test-utils/only-workspaces';
import { executeJob } from './job-handlers';

/**
 * A recurring job queues its own next run. A handler that stops doing so is not noticed by anybody: the job
 * simply never runs again until the next deploy. One that queues two makes the runs multiply.
 *
 * Every job runs for real, but sees one empty workspace: spec files share the database, and these jobs would
 * otherwise send, delete and charge in the workspaces of the other files.
 */

// The runs delete and count queue rows of all workspaces.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;
const TENANT_ID = String(Math.floor(Math.random() * 100_000_000) + 10_000_000);
const TYPES = Object.keys(CRON_JOBS).filter(isCronJobType);
/** The statistics are dated by the UTC day, so that job runs at a fixed time instead of after an interval. */
const NIGHTLY_AT = '02:30:00';
const HALF_HOUR_MS = 30 * 60 * 1000;

const deleteRuns = (): Promise<unknown> =>
  db
    .deleteFrom('background_jobs')
    .where(sql<string>`payload->>'type'`, 'in', TYPES)
    .where('tenant_id', 'is', null)
    .execute();

const queuedRuns = (type: CronJobType) =>
  db
    .selectFrom('background_jobs')
    .select(['status', 'run_at', 'payload', 'priority', 'max_attempts'])
    .where(sql<string>`payload->>'type'`, '=', type)
    .where('tenant_id', 'is', null)
    .execute();

const run = (type: CronJobType): Promise<void> =>
  runWithTenant(TENANT_ID, () => executeJob({ type }, onlyWorkspaces(db, [TENANT_ID]), '1', 'worker'));

describe('a recurring job', () => {
  beforeAll(async () => {
    // Untyped like the sibling specs: it sets only the columns that the tests are about.
    await (db as any).insertInto('tenants').values({ id: TENANT_ID, name: 'Recurring jobs' }).execute();
  });

  beforeEach(async () => {
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    await deleteRuns();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await deleteRuns();
    await db.deleteFrom('dashboard_stats_snapshots').where('tenant_id', '=', TENANT_ID).execute();
    await db.deleteFrom('tenants').where('id', '=', TENANT_ID).execute();
  });

  it.each(TYPES)('%s queues exactly one next run at its interval, also when it runs twice', async (type) => {
    const before = Date.now();
    await run(type);
    const after = Date.now();
    await run(type);

    const runs = await queuedRuns(type);
    expect(runs).toEqual([
      {
        status: 'pending',
        run_at: expect.any(Date),
        payload: { type },
        priority: RECURRING_JOB_PRIORITY,
        max_attempts: 3,
      },
    ]);
    const runAt = runs[0]?.run_at ?? new Date(0);
    if (type === 'refresh_dashboard_stats') {
      expect(runAt.toISOString().slice(11, 19)).toBe(NIGHTLY_AT);
      expect(runAt.getTime() - before).toBeGreaterThanOrEqual(HALF_HOUR_MS);
      expect(runAt.getTime() - after).toBeLessThanOrEqual(CRON_JOBS[type] + HALF_HOUR_MS);
    } else {
      expect(runAt.getTime()).toBeGreaterThanOrEqual(before + CRON_JOBS[type]);
      expect(runAt.getTime()).toBeLessThanOrEqual(after + CRON_JOBS[type]);
    }
  });
});
