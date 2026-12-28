import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addAutomation,
  addPeople,
  type AutomationWorkspace,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { WorkflowsController } from './controller';

/** What the Automations page reads: the automations of the workspace, and the latest runs of one of them. */
const daysAgo = (days: number): Date => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

describe('the Automations page', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  const automations = new WorkflowsController();
  let w: AutomationWorkspace;
  let other: AutomationWorkspace;
  let welcome: string;
  let thanks: string;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    other = await seedAutomationWorkspace();
    welcome = await addAutomation(w, {
      trigger_type: 'manual',
      steps: [{ kind: 'wait', delay_days: 2 }, { kind: 'create_task' }],
    });
    thanks = await addAutomation(w, { trigger_type: 'donation_received' });
    await addAutomation(other, { trigger_type: 'manual' });
  });
  afterEach(async () => {
    await removeWorkspace(w);
    await removeWorkspace(other);
  });

  const addRun = (workflow_id: string, created_at: Date, values: object = {}): Promise<unknown> =>
    db
      .insertInto('workflow_runs')
      .values({
        tenant_id: w.tenantId,
        workflow_id,
        step_number: 1,
        step_kind: 'wait',
        status: 'success',
        created_at,
        ...values,
      })
      .execute();

  it('lists each automation with its own steps, its runs of 30 days and its newest run', async () => {
    await addRun(welcome, daysAgo(40));
    await addRun(welcome, daysAgo(3), { status: 'failed', step_number: 2, step_kind: 'create_task', error: 'No task' });
    await addRun(welcome, daysAgo(5));
    await addRun(thanks, daysAgo(60), { step_number: 1 });

    const { rows, summary } = await automations.getWorkflowsList(w.tenantId);

    const row = (id: string) => rows.find((r) => String(r.id) === id);
    expect(rows.map((r) => String(r.id)).sort()).toEqual([welcome, thanks].sort());
    expect(row(welcome)).toMatchObject({
      runs_30d: 2,
      steps: [
        { step_number: 1, kind: 'wait', delay_days: 2 },
        { step_number: 2, kind: 'create_task' },
      ],
      last_run_status: 'failed',
      last_run_error: 'No task',
    });
    expect(row(thanks)).toMatchObject({
      runs_30d: 0,
      steps: [{ step_number: 1, kind: 'wait', delay_days: 5 }],
      last_run_status: 'success',
    });
    expect(summary).toEqual({ total: 2, active: 2, runs30d: 2 });
  });

  it('takes the later step as the newest run when steps ran in one go and share one time', async () => {
    const time = daysAgo(1);
    await addRun(welcome, time, { status: 'skipped', error: 'Not subscribed' });
    for (const step_number of [2, 3, 4]) await addRun(welcome, time, { step_number, step_kind: 'create_task' });

    const { rows } = await automations.getWorkflowsList(w.tenantId);
    expect(rows.find((r) => String(r.id) === welcome)).toMatchObject({ last_run_status: 'success' });
    const runs = await automations.getRuns(w.tenantId, welcome);
    expect(runs.map((r) => r.step_number)).toEqual([4, 3, 2, 1]);
  });

  it('is empty for a workspace without automations', async () => {
    await removeWorkspace(other);
    other = await seedAutomationWorkspace();
    expect(await automations.getWorkflowsList(other.tenantId)).toEqual({
      rows: [],
      summary: { total: 0, active: 0, runs30d: 0 },
    });
  });

  it('shows the newest runs of one automation with the person, and none to another workspace', async () => {
    const [dana] = await addPeople(w, 'Dana');
    await addRun(welcome, daysAgo(3), { person_id: dana });
    await addRun(welcome, daysAgo(1), { step_number: 2 });
    await addRun(welcome, daysAgo(5));
    await addRun(thanks, daysAgo(0));

    const runs = await automations.getRuns(w.tenantId, welcome, 2);
    expect(runs.map((r) => [r.step_number, r.person_first_name])).toEqual([
      [2, null],
      [1, 'Dana'],
    ]);
    expect(await automations.getRuns(other.tenantId, welcome)).toEqual([]);
  });
});
