import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../jobs/job-handlers', () => ({ executeJob: vi.fn() }));

import { executeJob } from '../../jobs/runtime';
import { BaseRepository } from '../base.repo';
import { databaseScope } from '../tenant-context';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { BackgroundJobWorker } from './worker';

/**
 * A job may only reach the rows of the workspace that its payload names, so that a wrong query in a handler
 * cannot change another workspace. Most payloads say `tenant_id`; the oldest ones, among them the newsletter
 * send, say `tenantId`. A recurring job names none and visits all workspaces.
 */
// The worker claims from the whole queue.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;
// Above any priority production code uses, so that the worker takes this file's row.
const SPEC_CLAIM_PRIORITY = 1000;
const QUEUE = `scope-${Math.random()}`;

describe('the rows that a running job can reach', () => {
  afterEach(async () => {
    vi.mocked(executeJob).mockReset();
    await db.deleteFrom('background_jobs').where('queue', '=', QUEUE).execute();
  });

  it.each([
    [
      { type: 'refresh_list', tenant_id: '4711' },
      { tenantId: '4711', allTenants: false },
    ],
    [
      { type: 'send-newsletter', tenantId: '4712' },
      { tenantId: '4712', allTenants: false },
    ],
    [{ type: 'check_due_tasks' }, { tenantId: '', allTenants: true }],
  ])('for %j are those of %j', async (payload, expected) => {
    await db
      .insertInto('background_jobs')
      .values({
        tenant_id: null,
        queue: QUEUE,
        status: 'pending',
        payload: JSON.stringify(payload),
        run_at: new Date(),
        priority: SPEC_CLAIM_PRIORITY,
        max_attempts: 1,
      })
      .execute();
    const scopes: unknown[] = [];
    vi.mocked(executeJob).mockImplementation(() => {
      scopes.push(databaseScope());
      return Promise.resolve();
    });

    const worker = new BackgroundJobWorker() as unknown as { processNextJob(): Promise<boolean> };
    expect(await worker.processNextJob()).toBe(true);

    expect(scopes).toEqual([expected]);
  });
});
