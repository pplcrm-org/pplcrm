import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  type AutomationWorkspace,
  addAutomation,
  addPeople,
  makeEnrollmentsDue,
  randomId,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { WorkflowsController } from '../../modules/workflows/controller';
import { handleProcessDripWorkflows } from './workflows.handlers';

/** The steps that give work to a colleague: the colleague must learn what to do, for whom and by when. */
describe('the "Create task" and "Notify team" steps', () => {
  useExclusiveDbLock(DB_TEST_LOCKS.DUE_ENROLLMENTS);
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  let w: AutomationWorkspace;
  let colleagueId: string;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    colleagueId = randomId();
    await db
      .insertInto('authusers')
      .values({
        id: colleagueId,
        tenant_id: w.tenantId,
        email: `colleague-${colleagueId}@example.com`,
        password: 'x',
        first_name: 'Robin',
        last_name: 'Colleague',
        role: 'user',
        verified: true,
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .execute();
  });

  afterEach(() => removeWorkspace(w));

  /** Runs one step for one person and returns that person's id. */
  async function run(step: { kind: string; config: object }, firstName = 'Dana'): Promise<string> {
    const workflowId = await addAutomation(w, { trigger_type: 'contact_created', steps: [step] });
    const [personId] = await addPeople(w, firstName);
    if (!personId) throw new Error('No person was added');
    await new WorkflowsController().enrollPerson(w.tenantId, personId, workflowId, w.userId);
    await makeEnrollmentsDue(w);
    await handleProcessDripWorkflows(db);
    return personId;
  }

  const rows = (table: string): Promise<any[]> =>
    db.selectFrom(table).selectAll().where('tenant_id', '=', w.tenantId).execute();

  const mailTo = async (email: string): Promise<any[]> =>
    (await rows('background_jobs')).map((job) => job.payload).filter((payload) => payload.to === email);

  it('gives the task to the chosen colleague with a due date, and tells them', async () => {
    const personId = await run({
      kind: 'create_task',
      config: { task_title: 'Call this person', task_assignee_id: colleagueId, task_due_days: 3 },
    });

    const [task] = await rows('tasks');
    const today = Date.parse(new Date().toISOString().slice(0, 10));
    expect(task).toMatchObject({ name: 'Call this person', assigned_to: colleagueId, person_id: personId });
    // The workspace's day can differ by one from the day in UTC.
    const daysAhead = (task.due_at.getTime() - today) / 86_400_000;
    expect([2, 3, 4]).toContain(daysAhead);

    const [notice] = await rows('notifications');
    expect(notice).toMatchObject({ user_id: colleagueId, link: `/tasks/${task.id}` });
    expect(notice.message).toBe('Call this person (Dana)');
    expect(await mailTo(`colleague-${colleagueId}@example.com`)).toHaveLength(1);
  });

  it('creates the task without an assignee, and says why, when the colleague has left', async () => {
    await db.updateTable('authusers').set({ deactivated_at: new Date() }).where('id', '=', colleagueId).execute();
    await run({ kind: 'create_task', config: { task_title: 'Call', task_assignee_id: colleagueId } });

    const [task] = await rows('tasks');
    expect(task.assigned_to).toBeNull();
    expect(task.details).toContain('no longer an active user');
    expect(await rows('notifications')).toEqual([]);
    expect(await mailTo(`colleague-${colleagueId}@example.com`)).toEqual([]);
  });

  it('control: a task step without an assignee or a due date still creates the task', async () => {
    await run({ kind: 'create_task', config: { task_title: 'Call' } });
    expect((await rows('tasks'))[0]).toMatchObject({ name: 'Call', assigned_to: null, due_at: null });
    expect(await rows('notifications')).toEqual([]);
  });

  it('does not let a name typed into a public form add markup to the task', async () => {
    await run({ kind: 'create_task', config: {} }, '<a>Dana</a>');
    expect((await rows('tasks'))[0].details).toBe('Automation task for &lt;a&gt;Dana&lt;/a&gt;');
  });

  it('says in the notification who it is about, and links to them', async () => {
    const personId = await run({
      kind: 'notify_team',
      config: { notify_user_id: colleagueId, notify_message: 'Consider a personal call.' },
    });
    expect((await rows('notifications'))[0]).toMatchObject({
      user_id: colleagueId,
      message: 'Dana: Consider a personal call.',
      link: `/people/${personId}`,
    });
  });

  it('puts a person on a static list once, also when they are on it already', async () => {
    const listId = randomId();
    const by = { createdby_id: w.userId, updatedby_id: w.userId };
    await db
      .insertInto('lists')
      .values({ id: listId, tenant_id: w.tenantId, campaign_id: w.campaignId, name: 'L', object: 'people', ...by })
      .execute();
    await run({ kind: 'add_to_list', config: { list_id: listId } });
    const [member] = await rows('map_lists_persons');
    await db
      .updateTable('workflow_enrollments')
      .set({ status: 'active' })
      .where('tenant_id', '=', w.tenantId)
      .execute();
    await makeEnrollmentsDue(w);
    await handleProcessDripWorkflows(db);

    expect(await rows('map_lists_persons')).toEqual([member]);
    expect((await rows('workflow_runs')).map((r) => r.status)).toEqual(['success', 'success']);
  });
});
