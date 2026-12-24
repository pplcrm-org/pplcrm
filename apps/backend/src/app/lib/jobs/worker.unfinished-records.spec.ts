import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { importFailureHook } from '../../jobs/handlers/import.handlers';
import { BaseRepository } from '../base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { BackgroundJobWorker } from './worker';

/**
 * Records that read "in progress" while no job is left to finish them, and records whose job is
 * still waiting (J1:BG-7, J1:BG-10, P3:JOBS-3).
 */
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

interface WorkerInternals {
  recoverStaleJobs(): Promise<void>;
}
const worker = new BackgroundJobWorker() as unknown as WorkerInternals;
const sweep = (): Promise<void> => worker.recoverStaleJobs();

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const MINUTE_MS = 60_000;
const ago = (minutes: number): Date => new Date(Date.now() - minutes * MINUTE_MS);
const LONG_AGO_MIN = 61;
const RECENT_MIN = 10;

type RecordTable = 'data_exports' | 'data_imports' | 'newsletters' | 'receipt_statement_runs';
type JobState = 'completed' | 'failed' | 'pending' | 'processing';

let tenantId: string;
let userId: string;
let campaignId: string;

beforeEach(async () => {
  tenantId = rand();
  userId = rand();
  campaignId = rand();
  const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  await db.insertInto('tenants').values({ id: tenantId, name: 'Unfinished records' }).execute();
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
  await db
    .insertInto('campaigns')
    .values({ ...audit, id: campaignId, admin_id: userId, name: 'Office', kind: 'office' })
    .execute();
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const table of [
    'background_jobs',
    'notifications',
    'data_imports',
    'data_exports',
    'receipt_statement_runs',
    'newsletters',
    'campaigns',
    'authusers',
  ] as const) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
});

const statusOf = async (table: RecordTable, id: string): Promise<string> => {
  const row = await db
    .selectFrom(table)
    .select('status')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return String(row.status);
};

const addJob = async (payload: Record<string, unknown>, status: JobState, minutesAgo = LONG_AGO_MIN): Promise<void> => {
  const locked = status === 'processing';
  await db
    .insertInto('background_jobs')
    .values({
      tenant_id: tenantId,
      queue: 'default',
      status,
      payload: JSON.stringify(payload),
      run_at: ago(minutesAgo),
      locked_at: locked ? ago(1) : null,
      locked_by: locked ? 'live-worker' : null,
      attempts: status === 'pending' ? 0 : 1,
      max_attempts: 3,
    })
    .execute();
};

const jobCount = async (): Promise<number> =>
  (await db.selectFrom('background_jobs').select('id').where('tenant_id', '=', tenantId).execute()).length;

/** One record of each kind that a job works on, "in progress" since `minutesAgo`, and that job's payload. */
const RECORDS: ReadonlyArray<{
  name: string;
  table: RecordTable;
  givenUp: string;
  add(minutesAgo: number): Promise<{ id: string; payload: Record<string, unknown> }>;
}> = [
  {
    name: 'an import',
    table: 'data_imports',
    givenUp: 'failed',
    add: async (minutesAgo) => {
      const row = await db
        .insertInto('data_imports')
        .values({
          tenant_id: tenantId,
          file_name: 'people.csv',
          source: 'persons',
          status: 'processing',
          updated_at: ago(minutesAgo),
          createdby_id: userId,
          updatedby_id: userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const id = String(row.id);
      return { id, payload: { type: 'import_csv', import_id: id, tenant_id: tenantId } };
    },
  },
  {
    name: 'an export',
    table: 'data_exports',
    givenUp: 'failed',
    add: async (minutesAgo) => {
      const row = await db
        .insertInto('data_exports')
        .values({
          tenant_id: tenantId,
          user_id: userId,
          entity: 'persons',
          file_name: 'people.csv',
          status: 'pending',
          created_at: ago(minutesAgo),
          updated_at: ago(minutesAgo),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const id = String(row.id);
      return { id, payload: { type: 'export_csv', export_id: id, tenant_id: tenantId } };
    },
  },
  {
    name: 'a year-end run',
    table: 'receipt_statement_runs',
    givenUp: 'failed',
    add: async (minutesAgo) => {
      const row = await db
        .insertInto('receipt_statement_runs')
        .values({
          tenant_id: tenantId,
          year: 2025,
          donors_total: 3,
          status: 'running',
          updated_at: ago(minutesAgo),
          requested_by: userId,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const id = String(row.id);
      return { id, payload: { type: 'run-year-end-statements', run_id: id, tenant_id: tenantId } };
    },
  },
  {
    name: 'a newsletter',
    table: 'newsletters',
    givenUp: 'paused',
    add: async (minutesAgo) => {
      const id = rand();
      await db
        .insertInto('newsletters')
        .values({
          id,
          tenant_id: tenantId,
          campaign_id: campaignId,
          name: 'Spring update',
          subject: 'Hello',
          html_content: '<p>Hi</p>',
          status: 'sending',
          updated_at: ago(minutesAgo),
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
      return { id, payload: { type: 'send-newsletter', newsletterId: id, tenantId, userId, offset: 0 } };
    },
  },
];

describe.each(RECORDS)('$name in progress', ({ table, givenUp, add }) => {
  it.each(['pending', 'processing'] as const)('is left alone while its job is %s, however old it is', async (job) => {
    const { id, payload } = await add(LONG_AGO_MIN);
    const before = await statusOf(table, id);
    await addJob(payload, 'failed'); // an earlier try
    await addJob(payload, job);

    await sweep();

    expect({ status: await statusOf(table, id), jobs: await jobCount() }).toEqual({ status: before, jobs: 2 });
  });

  it('is given up at once when its last job failed', async () => {
    const { id, payload } = await add(RECENT_MIN);
    await addJob(payload, 'failed', RECENT_MIN);

    await sweep();

    expect(await statusOf(table, id)).toBe(givenUp);
  });

  it('is given up when its last job ended an hour ago without finishing it', async () => {
    const { id, payload } = await add(LONG_AGO_MIN);
    await addJob(payload, 'completed');

    await sweep();

    expect(await statusOf(table, id)).toBe(givenUp);
  });

  it('is left alone when its last job ended a moment ago', async () => {
    const { id, payload } = await add(RECENT_MIN);
    const before = await statusOf(table, id);
    await addJob(payload, 'completed', RECENT_MIN);

    await sweep();

    expect(await statusOf(table, id)).toBe(before);
  });
});

describe('a record whose job row no longer exists', () => {
  it.each(RECORDS.filter((record) => record.table !== 'newsletters'))(
    '$name is given up after an hour',
    async (kind) => {
      const old = await kind.add(LONG_AGO_MIN);

      await sweep();

      expect(await statusOf(kind.table, old.id)).toBe(kind.givenUp);
    },
  );

  it('a newsletter is left alone, because the people already mailed are not known', async () => {
    const newsletter = RECORDS.find((record) => record.table === 'newsletters');
    if (!newsletter) throw new Error('no newsletter case');
    const { id } = await newsletter.add(LONG_AGO_MIN);

    await sweep();

    expect(await statusOf('newsletters', id)).toBe('sending');
  });
});

describe('a record that could not be written when its job was given up', () => {
  it('is written by the next sweep', async () => {
    const importCase = RECORDS.find((record) => record.table === 'data_imports');
    if (!importCase) throw new Error('no import case');
    const { id, payload } = await importCase.add(RECENT_MIN);
    await db
      .insertInto('background_jobs')
      .values({
        tenant_id: tenantId,
        queue: 'default',
        status: 'processing',
        payload: JSON.stringify(payload),
        run_at: ago(40),
        locked_at: ago(40),
        locked_by: 'dead-worker',
        attempts: 3,
        max_attempts: 3,
      })
      .execute();
    const hook = vi
      .spyOn(importFailureHook, 'onPermanentFailure')
      .mockRejectedValueOnce(new Error('connection terminated'))
      .mockRejectedValueOnce(new Error('connection terminated'));

    await sweep();
    expect(await statusOf('data_imports', id)).toBe('processing');
    hook.mockRestore();

    await sweep();
    expect(await statusOf('data_imports', id)).toBe('failed');
  });
});
