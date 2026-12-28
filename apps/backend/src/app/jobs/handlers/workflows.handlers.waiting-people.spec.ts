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
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { NewsletterPreflightService } from '../../modules/newsletters/preflight.service';
import { handleProcessDripWorkflows } from './workflows.handlers';

/**
 * One run of the automation job takes the 500 people who have been due longest, over all workspaces.
 * People who cannot go on must not use up the run (A13-4).
 */
describe('people who wait in an automation that does not run', () => {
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

  it('serves another workspace in the next run when a full run of people cannot be handled', async () => {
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
      expect(await stillDue(small)).toBe(1);
      await handleProcessDripWorkflows(db);
    } finally {
      check.mockRestore();
    }

    expect(await stillDue(small)).toBe(0);
    const waiting = await db
      .selectFrom('workflow_enrollments')
      .select('id')
      .where('tenant_id', '=', large.tenantId)
      .where('status', '=', 'active')
      .where('next_run_at', '>', new Date())
      .execute();
    expect(waiting).toHaveLength(ONE_RUN);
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
