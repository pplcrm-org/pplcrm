import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';

import { AUTOMATION_STEP_FAILED_MESSAGE } from '../../lib/failure-text';
import { BaseRepository } from '../../lib/base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import {
  addRecord,
  connectionsWaitingFor,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { PersonsMergeRepo } from '../../modules/persons/repositories/persons-merge.repo';
import { PersonsService } from '../../modules/persons/services/persons.service';
import { WorkflowsController } from '../../modules/workflows/controller';
import { handleProcessDripWorkflows } from './workflows.handlers';

/**
 * The automation job locks the enrollment and then needs the person; a merge locks the person and then
 * needs the enrollment. The database ends one of them. When it ends the automation step, the step must be
 * tried again and not recorded as failed (G3-4).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = BaseRepository.dbInstance as any;

useExclusiveDbLock(DB_TEST_LOCKS.DUE_ENROLLMENTS);

describe('an automation step while the person is merged', () => {
  let w: MergeWorkspace;
  let keep: string;
  let removed: string;
  const by = () => ({ tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId });

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    keep = await addRecord(w, 'persons', { first_name: 'Rosa' });
    removed = await addRecord(w, 'persons', { first_name: 'Rosa' });
    const tag = await db
      .insertInto('tags')
      .values({ ...by(), name: 'welcomed' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const workflow = await db
      .insertInto('workflows')
      .values({ ...by(), name: 'Welcome', trigger_type: 'manual', status: 'active' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('workflow_steps')
      .values({
        tenant_id: w.tenantId,
        workflow_id: workflow.id,
        step_number: 1,
        kind: 'add_tag',
        config: JSON.stringify({ tag_id: String(tag.id) }),
        delay_days: 0,
        delay_unit: 'days',
      })
      .execute();
    await db
      .insertInto('workflow_enrollments')
      .values({
        tenant_id: w.tenantId,
        workflow_id: workflow.id,
        person_id: keep,
        status: 'active',
        current_step_number: 1,
        next_run_at: new Date('1990-01-01T00:00:00Z'),
      })
      .execute();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'background_jobs',
      'workflow_runs',
      'workflow_enrollments',
      'workflow_steps',
      'workflows',
      'map_peoples_tags',
      'tags',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await removeMergeWorkspace(w);
  });

  const merge = () => new PersonsService().mergePersons({ target_id: keep, source_id: removed }, w.auth);
  const outcome = async () => ({
    runs: (
      await db.selectFrom('workflow_runs').select(['status', 'error']).where('tenant_id', '=', w.tenantId).execute()
    ).map((r: { status: string; error: string | null }) => `${r.status}: ${r.error}`),
    tagged: (await db.selectFrom('map_peoples_tags').select('person_id').where('tenant_id', '=', w.tenantId).execute())
      .length,
  });

  it('the step gives the tag when the merge comes afterwards', async () => {
    await handleProcessDripWorkflows(db);
    await merge();
    expect(await outcome()).toEqual({ runs: ['success: null'], tagged: 1 });
  });

  it('the step still gives the tag when a merge of the person runs at the same moment', async () => {
    // The merge has locked the person. The automation then locks the enrollment and waits for the person.
    const repo = PersonsMergeRepo.prototype as unknown as {
      fillBlankFieldsOnTarget: (trx: never, ctx: never) => Promise<void>;
    };
    const fill = repo.fillBlankFieldsOnTarget;
    let running: Promise<void> = Promise.resolve();
    vi.spyOn(repo, 'fillBlankFieldsOnTarget').mockImplementationOnce(async function (this: unknown, trx, ctx) {
      const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
      running = handleProcessDripWorkflows(db);
      await vi.waitFor(async () => expect(await connectionsWaitingFor(rows[0]?.pid ?? 0)).toBeGreaterThan(0), 8000);
      return fill.call(this, trx, ctx);
    });
    await Promise.allSettled([merge()]);
    await running;
    await handleProcessDripWorkflows(db);
    expect(await outcome()).toEqual({ runs: ['success: null'], tagged: 1 });
  });

  it.each([
    ['a deadlock', '40P01', 4],
    ['a lock timeout', '55P03', 2],
  ])('a step that always ends in %s is recorded as failed after a few runs', async (_name, code, runs) => {
    const add = vi
      .spyOn(WorkflowsController.prototype, 'queueTagAddedTriggers')
      .mockRejectedValue(Object.assign(new Error('cancelled'), { code }));
    await handleProcessDripWorkflows(db);
    expect(add).toHaveBeenCalledTimes(runs);
    expect(await outcome()).toEqual({ runs: [`failed: ${AUTOMATION_STEP_FAILED_MESSAGE}`], tagged: 0 });
    const enrollment = await db
      .selectFrom('workflow_enrollments')
      .select('status')
      .where('tenant_id', '=', w.tenantId)
      .executeTakeFirstOrThrow();
    expect(enrollment.status).toBe('completed');
  });
});
