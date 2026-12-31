import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The automation job queues its own next run; that is not what these tests are about.
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: vi.fn(() => Promise.resolve()),
}));

import { BaseRepository } from '../../lib/base.repo';
import type { AutomationWorkspace } from '../../lib/test-utils/automation-workspace';
import {
  addAutomation,
  addPeople,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { scheduleNextRun } from '../../lib/jobs/reschedule';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { CRON_JOBS } from '../../lib/jobs/cron-registry';
import { NewsletterPreflightService } from '../../modules/newsletters/preflight.service';
import { handleProcessDripWorkflows } from './workflows.handlers';

/**
 * One run of the automation job takes 500 people. The workspaces take turns, each with the person who
 * has been due longest. People who cannot go on must not use up the run (A13-4).
 */
describe('which people one run of the automation job takes', () => {
  useExclusiveDbLock(DB_TEST_LOCKS.DUE_ENROLLMENTS);
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  /** The size of one run (ENROLLMENT_BATCH_SIZE). */
  const ONE_RUN = 500;
  const LONG_DUE = new Date('1990-01-01T00:00:00Z');
  const DUE = new Date('1990-01-02T00:00:00Z');

  let large: AutomationWorkspace;
  let small: AutomationWorkspace;

  beforeEach(async () => {
    large = await seedAutomationWorkspace();
    small = await seedAutomationWorkspace();
  });

  afterEach(async () => {
    await removeWorkspace(large);
    await removeWorkspace(small);
  });

  async function enroll(w: AutomationWorkspace, count: number, next_run_at: Date, firstName = 'Pat'): Promise<string> {
    const workflow_id = await addAutomation(w, { trigger_type: 'contact_created' });
    const people = await addPeople(w, firstName, count);
    await db
      .insertInto('workflow_enrollments')
      .values(
        people.map((person_id) => ({ tenant_id: w.tenantId, workflow_id, person_id, status: 'active', next_run_at })),
      )
      .execute();
    return workflow_id;
  }

  /** How many people of the workspace are still waiting for a run that is due. */
  async function stillDue(w: AutomationWorkspace): Promise<number> {
    const rows = await db
      .selectFrom('workflow_enrollments')
      .select('id')
      .where('tenant_id', '=', w.tenantId)
      .where('status', '=', 'active')
      .where('next_run_at', '<=', new Date())
      .execute();
    return rows.length;
  }

  const setStatus = (id: string, status: string): Promise<unknown> =>
    db.updateTable('workflows').set({ status }).where('tenant_id', '=', large.tenantId).where('id', '=', id).execute();

  it('serves another workspace in the same run when a full run of people waits in a paused automation', async () => {
    const paused = await enroll(large, ONE_RUN, LONG_DUE);
    await setStatus(paused, 'paused');
    await enroll(small, 1, DUE);

    await handleProcessDripWorkflows(db);

    expect(await stillDue(small)).toBe(0);
    // Nothing was written for the people who wait.
    expect(await stillDue(large)).toBe(ONE_RUN);
  });

  it('runs the other automations of a workspace while one is paused', async () => {
    await setStatus(await enroll(large, 1, LONG_DUE), 'paused');
    await enroll(large, 1, LONG_DUE, 'Dana');

    await handleProcessDripWorkflows(db);

    expect(await stillDue(large)).toBe(1);
  });

  it('goes on with the people as soon as the automation is switched on again', async () => {
    const workflowId = await enroll(large, 3, LONG_DUE);
    await setStatus(workflowId, 'paused');
    await handleProcessDripWorkflows(db);
    expect(await stillDue(large)).toBe(3);

    await setStatus(workflowId, 'active');
    await handleProcessDripWorkflows(db);

    expect(await stillDue(large)).toBe(0);
  });

  it('serves another workspace in the same run when a full run of people cannot be handled', async () => {
    await enroll(large, ONE_RUN, LONG_DUE);
    await db
      .updateTable('workflow_steps')
      .set({ kind: 'send_email' })
      .where('tenant_id', '=', large.tenantId)
      .execute();
    await enroll(small, 1, DUE);
    const check = vi
      .spyOn(NewsletterPreflightService.prototype, 'automationEmailProblem')
      .mockRejectedValue(new Error('The check does not answer'));

    try {
      await handleProcessDripWorkflows(db);
      expect(await stillDue(small)).toBe(0);
      // The one place that the other workspace took.
      expect(await stillDue(large)).toBe(1);
      await handleProcessDripWorkflows(db);
    } finally {
      check.mockRestore();
    }

    const waiting = await db
      .selectFrom('workflow_enrollments')
      .select('id')
      .where('tenant_id', '=', large.tenantId)
      .where('status', '=', 'active')
      .where('next_run_at', '>', new Date())
      .execute();
    expect(waiting).toHaveLength(ONE_RUN);
  });

  it('shares a run between two workspaces and gives one the places that the other does not need', async () => {
    await enroll(large, ONE_RUN + 100, LONG_DUE);
    await enroll(small, 30, DUE);

    await handleProcessDripWorkflows(db);

    expect(await stillDue(small)).toBe(0);
    expect(await stillDue(large)).toBe(ONE_RUN + 100 - (ONE_RUN - 30));
  });

  it('gives two workspaces that both have more people due half of the run each', async () => {
    await enroll(large, ONE_RUN, LONG_DUE);
    await enroll(small, ONE_RUN / 2 + 10, DUE);

    await handleProcessDripWorkflows(db);

    expect(await stillDue(large)).toBe(ONE_RUN / 2);
    expect(await stillDue(small)).toBe(10);
  });

  it('takes the people of one workspace in the order in which they became due', async () => {
    // Stored in the opposite order, so that the order of the ids is not the order of the dates.
    const later = await enroll(large, 10, DUE, 'Later');
    const earlier = await enroll(large, ONE_RUN - 1, LONG_DUE, 'Earlier');

    await handleProcessDripWorkflows(db);

    const waiting = await db
      .selectFrom('workflow_enrollments')
      .select('workflow_id')
      .where('tenant_id', '=', large.tenantId)
      .where('workflow_id', 'in', [later, earlier])
      .where('status', '=', 'active')
      .where('next_run_at', '<=', new Date())
      .execute();
    expect(waiting.map((row: { workflow_id: unknown }) => String(row.workflow_id))).toEqual(Array(9).fill(later));
  });

  it('starts the next run at once after a full run, and at the usual time after a smaller one', async () => {
    vi.mocked(scheduleNextRun).mockClear();
    await enroll(large, ONE_RUN - 1, LONG_DUE);
    await enroll(small, 1, DUE);
    await handleProcessDripWorkflows(db);
    expect(scheduleNextRun).toHaveBeenLastCalledWith(db, 'process_drip_workflows', 0);

    await enroll(large, ONE_RUN - 2, LONG_DUE, 'Robin');
    await enroll(small, 1, DUE, 'Robin');
    await handleProcessDripWorkflows(db);
    expect(scheduleNextRun).toHaveBeenLastCalledWith(db, 'process_drip_workflows', CRON_JOBS.process_drip_workflows);
  });

  it('postpones everyone of a workspace without automations in its plan in one go', async () => {
    await enroll(large, ONE_RUN + 100, LONG_DUE);
    await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', large.tenantId).execute();

    await handleProcessDripWorkflows(db);

    expect(await stillDue(large)).toBe(0);
    const active = await db
      .selectFrom('workflow_enrollments')
      .select('id')
      .where('tenant_id', '=', large.tenantId)
      .where('status', '=', 'active')
      .execute();
    expect(active).toHaveLength(ONE_RUN + 100);
  });
});
