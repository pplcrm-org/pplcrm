import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleMatchBoundaries } from '../../jobs/handlers/boundaries.handlers';
import { BoundariesController } from '../../modules/boundaries/controller';
import { BoundarySetsRepo } from '../../modules/boundaries/repositories/boundary-sets.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { BaseRepository } from '../base.repo';
import {
  addRecord,
  connectionsWaitingFor,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../test-utils/merge-workspace';
import { enqueueBoundaryMatch } from './boundary-jobs';

/**
 * D1:F12: a map change found a match job waiting and queued none of its own. The job could then start
 * before the change was stored, and the new area was never matched to households.
 */
const db = BaseRepository.dbInstance;

// The queue specs claim any waiting job, these included.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

describe('a map change while a match job is waiting', () => {
  let w: MergeWorkspace;
  let setId: string;

  const waiting = () =>
    db
      .selectFrom('background_jobs')
      .select(['id', 'payload'])
      .where('tenant_id', '=', w.tenantId)
      .where('status', '=', 'pending')
      .where(sql<string>`payload->>'type'`, '=', 'match_boundaries')
      .execute();

  /** Takes one waiting job the way the worker does (`claimNextPendingJob`); a locked one is skipped. */
  const claim = (id: string) =>
    db.transaction().execute(async (trx) => {
      const job = await trx
        .selectFrom('background_jobs')
        .select('id')
        .where('id', '=', id)
        .where('status', '=', 'pending')
        .forUpdate()
        .skipLocked()
        .executeTakeFirst();
      if (!job) return false;
      await trx.updateTable('background_jobs').set({ status: 'processing' }).where('id', '=', id).execute();
      return true;
    });

  async function runJob(job: { id: string; payload: unknown }): Promise<void> {
    if (!(await claim(String(job.id)))) return;
    await handleMatchBoundaries(job.payload as never, db, String(job.id));
    await db.updateTable('background_jobs').set({ status: 'completed' }).where('id', '=', job.id).execute();
  }

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    const set = await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: w.tenantId,
        slug: 'wards',
        label: 'Wards',
        jurisdiction: 'other',
        role: 'subdivision',
        source: 'drawn',
        createdby_id: w.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    setId = String(set.id);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeMergeWorkspace(w);
  });

  it('control: changes made one after another share the waiting job', async () => {
    await enqueueBoundaryMatch(db, w.tenantId, setId);
    await enqueueBoundaryMatch(db, w.tenantId, setId);
    expect(await waiting()).toHaveLength(1);
  });

  it('matches the area when the worker looks for work before the change is stored', async () => {
    const householdId = await addRecord(w, 'households', { lat: 41.5, lng: -87.5, geocoding_status: 'success' });
    await enqueueBoundaryMatch(db, w.tenantId, setId);
    const [job] = await waiting();
    if (!job) throw new Error('expected a waiting job');

    const original = BoundarySetsRepo.prototype.transaction;
    vi.spyOn(BoundarySetsRepo.prototype, 'transaction').mockImplementationOnce(function (this: BoundarySetsRepo) {
      const builder = original.call(this);
      const execute: typeof builder.execute = (callback) =>
        builder.execute(async (trx) => {
          const result = await callback(trx);
          await runJob(job);
          return result;
        });
      return Object.assign(Object.create(builder), { execute });
    });
    await new BoundariesController().addFeature(w.auth, {
      set_id: setId,
      name: 'Ward 1',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-88, 41],
            [-87, 41],
            [-87, 42],
            [-88, 42],
            [-88, 41],
          ],
        ],
      },
    });
    for (const left of await waiting()) await runJob(left);

    const areas = await db
      .selectFrom('household_districts')
      .select('name')
      .where('tenant_id', '=', w.tenantId)
      .where('household_id', '=', householdId)
      .execute();
    expect(areas).toEqual([{ name: 'Ward 1' }]);
  });

  it('queues a job of its own when the worker is taking the waiting one', async () => {
    await enqueueBoundaryMatch(db, w.tenantId, setId);
    const [job] = await waiting();
    if (!job) throw new Error('expected a waiting job');
    let queued: Promise<void> = Promise.resolve();
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('background_jobs').set({ status: 'processing' }).where('id', '=', job.id).execute();
      const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
      queued = enqueueBoundaryMatch(db, w.tenantId, setId);
      await vi.waitFor(async () => expect(await connectionsWaitingFor(rows[0]?.pid ?? 0)).toBe(1), { timeout: 5000 });
    });
    await queued;
    const left = await waiting();
    expect(left).toHaveLength(1);
    expect(left[0]?.id).not.toBe(job.id);
  });
});
