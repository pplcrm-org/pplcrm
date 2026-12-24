import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { BackgroundJobWorker } from '../../lib/jobs/worker';
import { StorageService } from '../../lib/storage.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { handleImportCsvJob } from './import.handlers';

/**
 * One import must have one job. A run that outlives its claim (a shutdown released its row, or the run
 * passed the time limit) has its own row back in the queue, so it must not queue a job for the rest.
 * When two jobs do meet, the rows that are left must keep a job, and one job giving up must not end
 * the import the other one is working on.
 */
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const CSV = `Name\n${['Ash', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir'].join('\n')}\n`;
/** Above every other row, so that the worker takes this file's job. */
const SPEC_PRIORITY = 9000;
const WORKER_ID = 'worker-spec';

let tenantId: string;
let userId: string;
let importId: string;

const payload = () => ({
  type: 'import_csv' as const,
  import_id: importId,
  tenant_id: tenantId,
  user_id: userId,
  source: 'companies' as const,
  storage_key: `imports/source/${tenantId}/x.csv`,
  mapping: { '0': 'name' },
  campaign_id: null,
  tags: [],
  file_name: 'companies.csv',
  duplicate_decision: null,
  list_name: null,
});

async function addJob(status: 'pending' | 'processing', attempts = 1): Promise<string> {
  const row = await db
    .insertInto('background_jobs')
    .values({
      tenant_id: tenantId,
      queue: 'default',
      status,
      attempts,
      priority: SPEC_PRIORITY,
      payload: JSON.stringify(payload()),
      run_at: new Date(Date.now() - 1000),
      max_attempts: 3,
      locked_at: status === 'processing' ? new Date() : null,
      locked_by: status === 'processing' ? WORKER_ID : null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

const openJobs = async (): Promise<string[]> =>
  (
    await db
      .selectFrom('background_jobs')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('status', 'in', ['pending', 'processing'])
      .orderBy('id')
      .execute()
  ).map((row) => String(row.id));

const importRow = () =>
  db
    .selectFrom('data_imports')
    .select(['status', 'processed_row_offset', 'inserted_count', 'error_message'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', importId)
    .executeTakeFirstOrThrow();

const csv = () => ({ stream: Readable.from([Buffer.from(CSV)]), contentLength: CSV.length });

beforeEach(async () => {
  tenantId = rand();
  userId = rand();
  const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  await db.insertInto('tenants').values({ id: tenantId, name: 'Two import jobs' }).execute();
  await db
    .insertInto('authusers')
    .values({
      ...audit,
      id: userId,
      email: `owner-${userId}@example.com`,
      password: 'x',
      first_name: 'Olive',
      last_name: 'Owner',
      role: 'owner',
      verified: true,
    })
    .execute();
  const row = await db
    .insertInto('data_imports')
    .values({
      ...audit,
      file_name: 'companies.csv',
      source: 'companies',
      status: 'pending',
      row_count: 0,
      inserted_count: 0,
      error_count: 0,
      skipped_count: 0,
      households_created: 0,
      processed_at: new Date(),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  importId = String(row.id);
  vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementation(async () => csv());
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const table of ['background_jobs', 'user_activity', 'companies', 'data_imports', 'authusers'] as const) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
});

describe('an import has one job', () => {
  it('a run that still holds its row queues exactly one job for the rest', async () => {
    const jobA = await addJob('processing');
    await handleImportCsvJob(payload(), db, { jobId: jobA, workerId: WORKER_ID, rowsPerRun: 2 });
    expect(Number((await importRow()).processed_row_offset)).toBe(2);
    expect((await openJobs()).filter((id) => id !== jobA)).toHaveLength(1);
  });

  it('a run whose row was put back in the queue leaves the rest to that row', async () => {
    const jobA = await addJob('processing');
    // What releaseInFlightJobs and the time limit both do to the row while the run goes on.
    await db
      .updateTable('background_jobs')
      .set({ status: 'pending', locked_at: null, locked_by: null, run_at: new Date(Date.now() + 90_000) })
      .where('id', '=', jobA)
      .execute();
    await handleImportCsvJob(payload(), db, { jobId: jobA, workerId: WORKER_ID, rowsPerRun: 2 });
    expect(Number((await importRow()).processed_row_offset)).toBe(2);
    expect(await openJobs()).toEqual([jobA]);
  });
});

describe('two jobs of one import', () => {
  /** Job B has saved the first two rows. The returned job A is put back in the queue on its last attempt. */
  const startTwoJobs = async (): Promise<{ jobA: string; jobB: string }> => {
    const jobB = await addJob('processing');
    await db.updateTable('background_jobs').set({ priority: 0 }).where('id', '=', jobB).execute();
    await handleImportCsvJob(payload(), db, { jobId: jobB, workerId: WORKER_ID, rowsPerRun: 2 });
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).where('id', '!=', jobB).execute();
    return { jobA: await addJob('pending', 2), jobB };
  };
  const runNextJob = async (): Promise<void> => {
    const worker = new BackgroundJobWorker() as unknown as { processNextJob(): Promise<boolean> };
    await worker.processNextJob();
  };
  const jobRow = (id: string) =>
    db.selectFrom('background_jobs').select(['status', 'attempts']).where('id', '=', id).executeTakeFirstOrThrow();

  it('the job that finds its rows saved by the other one waits, and imports the rows that are left', async () => {
    const { jobA, jobB } = await startTwoJobs();
    // While A reads the file, B saves its next rows and ends its part. B sees A and queues nothing.
    let first = true;
    vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementation(async () => {
      if (first) {
        first = false;
        await handleImportCsvJob(payload(), db, { jobId: jobB, workerId: WORKER_ID, rowsPerRun: 2 });
        await db.updateTable('background_jobs').set({ status: 'completed' }).where('id', '=', jobB).execute();
      }
      return csv();
    });
    await runNextJob();

    expect(await importRow()).toMatchObject({ status: 'processing', processed_row_offset: '4' });
    // The attempt is given back: losing to the other job is not a failure.
    expect(await jobRow(jobA)).toEqual({ status: 'pending', attempts: 2 });

    await db.updateTable('background_jobs').set({ run_at: new Date() }).where('id', '=', jobA).execute();
    await runNextJob();
    expect(await importRow()).toMatchObject({ status: 'completed', processed_row_offset: '6', inserted_count: 6 });
    expect(await jobRow(jobA)).toMatchObject({ status: 'completed' });
  });

  it.each([
    ['is still running', 'processing', 'processing'],
    ['has ended', 'completed', 'failed'],
  ] as const)('a job that gives up while the other one %s', async (_when, statusOfB, importStatus) => {
    const { jobA, jobB } = await startTwoJobs();
    await db.updateTable('background_jobs').set({ status: statusOfB }).where('id', '=', jobB).execute();
    vi.spyOn(StorageService.prototype, 'downloadStream').mockRejectedValue(new Error('storage is down'));
    await runNextJob();
    expect(await jobRow(jobA)).toMatchObject({ status: 'failed' });
    expect((await importRow()).status).toBe(importStatus);
  });

  // "Try again" on a finished import would add its companies a second time.
  it('a job that gives up after the other one finished the import leaves it finished', async () => {
    const { jobA, jobB } = await startTwoJobs();
    vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementationOnce(async () => {
      vi.mocked(StorageService.prototype.downloadStream).mockImplementation(async () => csv());
      await handleImportCsvJob(payload(), db, { jobId: jobB, workerId: WORKER_ID });
      await db.updateTable('background_jobs').set({ status: 'completed' }).where('id', '=', jobB).execute();
      throw new Error('storage is down');
    });
    await runNextJob();
    expect(await jobRow(jobA)).toMatchObject({ status: 'failed' });
    expect(await importRow()).toMatchObject({ status: 'completed', inserted_count: 6, error_message: null });
  });
});
