import type { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../lib/base.repo';
import {
  addAutomation,
  addPeople,
  type AutomationWorkspace,
  completeEnrollments,
  enrolledIn,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { detectTaskSlaBreaches } from './workflows.handlers';

/** The hourly scan behind "A task is late", on real rows. workflows.handlers.spec.ts tests it with a fake database. */
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY);

describe('the automation that starts when a task is late', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  let w: AutomationWorkspace;
  let personId: string;
  let workflowId: string;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
    [personId] = (await addPeople(w, 'Dana')) as [string];
    workflowId = await addAutomation(w, { trigger_type: 'task_sla_breach' });
  });
  afterEach(async () => {
    await removeWorkspace(w);
  });

  const addTask = (values: object = {}): Promise<{ id: string }> =>
    db
      .insertInto('tasks')
      .values({
        tenant_id: w.tenantId,
        name: 'Call back',
        status: 'todo',
        person_id: personId,
        created_at: daysAgo(60),
        createdby_id: w.userId,
        updatedby_id: w.userId,
        ...values,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

  /** The scan reads the tasks of every workspace. Here it sees only this one, so that it changes no rows of other specs. */
  async function scan(): Promise<string[]> {
    const thisWorkspaceOnly = new Proxy(BaseRepository.dbInstance, {
      get(target, property): unknown {
        if (property === 'selectFrom') {
          return (table: string) =>
            table === 'tasks' ? db.selectFrom('tasks').where('tenant_id', '=', w.tenantId) : db.selectFrom(table);
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as Kysely<Models>;
    await detectTaskSlaBreaches(thisWorkspaceOnly);
    return enrolledIn(w, workflowId);
  }

  it('starts once for one late task, however often the scan runs', async () => {
    await addTask();
    expect(await scan()).toEqual([personId]);
    await completeEnrollments(w);
    expect(await scan()).toEqual([personId]);
  });

  it.each([
    ['is done', { status: 'done' }],
    ['is archived', { status: 'archived' }],
    ['was made just now', { created_at: new Date() }],
  ])('does not start for a task that %s', async (_which, values) => {
    await addTask(values);
    expect(await scan()).toEqual([]);
  });

  it('does not start for a task that an automation made, which would go on for ever', async () => {
    await addTask({ created_by_workflow_id: workflowId });
    expect(await scan()).toEqual([]);
  });

  it('starts at most once a week for one person', async () => {
    await addTask();
    await scan();
    await completeEnrollments(w);
    await addTask();
    expect(await scan()).toEqual([personId]);

    const setStart = (created_at: Date): Promise<unknown> =>
      db.updateTable('workflow_enrollments').set({ created_at }).where('tenant_id', '=', w.tenantId).execute();
    await setStart(daysAgo(8));
    await addTask();
    expect(await scan()).toEqual([personId, personId]);
  });

  it('another automation that the person was in this week does not stop it', async () => {
    const welcome = await addAutomation(w, { trigger_type: 'manual' });
    await db
      .insertInto('workflow_enrollments')
      .values({ tenant_id: w.tenantId, workflow_id: welcome, person_id: personId, status: 'completed' })
      .execute();
    await addTask();
    expect(await scan()).toEqual([personId]);
  });
});
