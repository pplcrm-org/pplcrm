import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The automation job queues its own next run; that is not what these tests are about.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

import { handleProcessDripWorkflows } from '../../jobs/handlers/workflows.handlers';
import { BaseRepository } from '../../lib/base.repo';
import type { AutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import {
  addAutomation,
  addPeople,
  makeEnrollmentsDue,
  randomId,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { WorkflowsController } from './controller';
import type { SequenceStepInput } from './controller';
import { WorkflowStepsRepo } from './repositories/workflow-steps.repo';

useExclusiveDbLock(DB_TEST_LOCKS.DUE_ENROLLMENTS);

/**
 * Saving the steps of an automation deletes them, inserts the new list and moves every person in the
 * automation to the new step numbers. These tests let the automation job, or a second save, run at the
 * same moment. They hold a row lock to stop one side at a known statement.
 */
describe('saving the steps of an automation while something else works on it', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  const controller = new WorkflowsController();
  const task = (title: string) => ({ kind: 'create_task' as const, config: { task_title: title } });
  const WAIT = { kind: 'wait' as const, delay_days: 3 };
  let w: AutomationWorkspace;
  let personId: string;
  let workflowId: string;
  let secondUserId: string;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    [personId] = (await addPeople(w, 'Pat')) as [string];
    secondUserId = randomId();
    await db
      .insertInto('authusers')
      .values({
        id: secondUserId,
        tenant_id: w.tenantId,
        email: `second-${secondUserId}@example.com`,
        password: 'x',
        first_name: 'Eve',
        last_name: 'Editor',
        verified: true,
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();
    workflowId = await addAutomation(w, { trigger_type: 'manual', steps: [task('Call'), WAIT, task('Later')] });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeWorkspace(w);
  });

  const save = (steps: SequenceStepInput[], userId: string): Promise<unknown> =>
    controller.saveSteps(w.tenantId, workflowId, steps, userId);
  const enroll = (): Promise<unknown> => controller.enrollPerson(w.tenantId, personId, workflowId, w.userId);

  /** Holds a row lock until `release` is called. */
  async function holdRow(table: 'authusers' | 'workflow_steps', id: string) {
    let release = (): void => undefined;
    const untilReleased = new Promise<void>((resolve) => (release = resolve));
    let held = (_pid: number): void => undefined;
    const holder = new Promise<number>((resolve) => (held = resolve));
    const done: Promise<void> = db.transaction().execute(async (trx: any) => {
      await trx.selectFrom(table).select('id').where('id', '=', id).forUpdate().execute();
      const pid = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
      held(pid.rows[0]?.pid ?? 0);
      await untilReleased;
    });
    return { pid: await holder, release, done };
  }

  /** How many connections wait, directly or through another one, for the connection `pid`. */
  async function waitingFor(pid: number): Promise<number> {
    const result = await sql<{ n: number }>`
      WITH RECURSIVE waiting(pid) AS (
        SELECT ${pid}::int
        UNION
        SELECT a.pid FROM pg_stat_activity a JOIN waiting ON waiting.pid = ANY (pg_blocking_pids(a.pid))
      )
      SELECT count(*)::int - 1 AS n FROM waiting`.execute(db);
    return result.rows[0]?.n ?? 0;
  }
  const untilWaiting = (pid: number, count: number): Promise<void> =>
    vi.waitFor(async () => expect(await waitingFor(pid)).toBe(count), { timeout: 5000, interval: 25 });

  async function taskNames(): Promise<string[]> {
    const rows = await db
      .selectFrom('tasks')
      .select('name')
      .where('tenant_id', '=', w.tenantId)
      .orderBy('id')
      .execute();
    return rows.map((r: { name: string }) => r.name);
  }

  async function runWhenDue(): Promise<void> {
    await makeEnrollmentsDue(w);
    await handleProcessDripWorkflows(db);
  }

  it('control: a step added in front does not repeat what a person already got', async () => {
    await enroll();
    await handleProcessDripWorkflows(db);
    await save([task('Intro'), task('Call'), WAIT, task('Later')], secondUserId);
    await runWhenDue();
    expect(await taskNames()).toEqual(['Call', 'Later']);
  });

  // D2:1, S3:MAIL-1
  it('does not repeat a step the job is running for a person when the save starts', async () => {
    await enroll();
    const owner = await holdRow('authusers', w.userId); // the job stops inside "Call"
    const job = handleProcessDripWorkflows(db);
    await untilWaiting(owner.pid, 1);
    const saving = save([task('Intro'), task('Call'), WAIT, task('Later')], secondUserId);
    await untilWaiting(owner.pid, 2);
    owner.release();
    await Promise.all([owner.done, job, saving]);

    await runWhenDue();

    expect(await taskNames()).toEqual(['Call', 'Later']);
  });

  // The same fault for a person the save did not see, because they were enrolled after it started.
  it('runs the new steps for a person who is enrolled during the save', async () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const insertSteps = WorkflowStepsRepo.prototype.insertSteps;
    let job: Promise<void> = Promise.resolve();
    vi.spyOn(WorkflowStepsRepo.prototype, 'insertSteps').mockImplementation(async function (
      this: WorkflowStepsRepo,
      rows,
      trx,
    ) {
      await insertSteps.call(this, rows, trx);
      const saver = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
      await enroll();
      let jobDone = false;
      job = handleProcessDripWorkflows(db).then(() => void (jobDone = true));
      // The job either waits for this save, or it has already run with the old steps.
      await vi.waitFor(async () => expect(jobDone || (await waitingFor(saver.rows[0]?.pid ?? 0)) === 1).toBe(true), {
        timeout: 5000,
        interval: 25,
      });
    });

    await save([task('Intro'), task('Call'), WAIT, task('Later')], secondUserId);
    await job;
    await runWhenDue();

    expect(await taskNames()).toEqual(['Intro', 'Call', 'Later']);
  });

  // D2:6
  it('keeps one list of steps when two people save at the same moment', async () => {
    const first = await db
      .selectFrom('workflow_steps')
      .select('id')
      .where('workflow_id', '=', workflowId)
      .where('step_number', '=', 1)
      .executeTakeFirstOrThrow();
    const row = await holdRow('workflow_steps', String(first.id)); // the first save stops at its delete
    const saveA = save([task('Call'), WAIT, task('A')], w.userId);
    await untilWaiting(row.pid, 1);
    const saveB = save([task('Call'), WAIT, task('B')], secondUserId);
    await untilWaiting(row.pid, 2);
    row.release();
    const results = await Promise.allSettled([saveA, saveB]);
    await row.done;

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    const steps = await controller.getSteps(w.tenantId, workflowId);
    expect(steps.map((s) => [s.step_number, s.kind, s.config])).toEqual([
      [1, 'create_task', { task_title: 'Call' }],
      [2, 'wait', null],
      [3, 'create_task', { task_title: 'B' }],
    ]);
  });
});
