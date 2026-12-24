import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { TasksController } from './controller';

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);

/** UX-13 and UX-14: tasks about a person, and one change made to several tasks. */
describe('tasks about a person, and changes to several tasks', () => {
  const controller = new TasksController();
  const [tenantId, otherTenantId, userId, colleagueId, strangerId] = [rand(), rand(), rand(), rand(), rand()];
  const auth = {
    tenant_id: tenantId,
    user_id: userId,
    role: 'owner',
    name: 'Tara',
    session_id: 's',
  } as IAuthKeyPayload;
  const by = { createdby_id: userId, updatedby_id: userId };
  const people: Record<string, string> = {};

  const addPerson = async (tenant_id: string, first_name: string | null, email: string): Promise<string> => {
    const household = await db
      .insertInto('households')
      .values({ ...by, tenant_id })
      .returning('id')
      .executeTakeFirstOrThrow();
    const person = await db
      .insertInto('persons')
      .values({ ...by, tenant_id, household_id: household.id, first_name, email })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(person.id);
  };

  const addTask = async (values: Record<string, unknown>): Promise<string> => {
    const task = await db
      .insertInto('tasks')
      .values({ ...by, tenant_id: tenantId, name: 'A task', status: 'todo', ...values })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(task.id);
  };

  const taskById = (id: string): Promise<any> =>
    db.selectFrom('tasks').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  const history = (id: string): Promise<any[]> =>
    db
      .selectFrom('user_activity')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('entity', '=', 'tasks')
      .where('entity_id', '=', id)
      .execute();

  beforeAll(async () => {
    for (const id of [tenantId, otherTenantId]) await db.insertInto('tenants').values({ id, name: 'Tasks' }).execute();
    for (const [id, tenant_id, first_name] of [
      [userId, tenantId, 'Tara'],
      [colleagueId, tenantId, 'Sam'],
      [strangerId, otherTenantId, 'Stranger'],
    ]) {
      await db
        .insertInto('authusers')
        .values({ ...by, id, tenant_id, email: `t-${id}@example.com`, password: 'x', first_name, last_name: 'Lee' })
        .execute();
    }
    people['named'] = await addPerson(tenantId, 'Amira', `amira-${tenantId}@example.com`);
    people['emailOnly'] = await addPerson(tenantId, null, `only-${tenantId}@example.com`);
    people['foreign'] = await addPerson(otherTenantId, 'Foreign', `foreign-${tenantId}@example.com`);
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    const both = [tenantId, otherTenantId];
    for (const table of ['notifications', 'user_activity', 'tasks', 'persons', 'households', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', 'in', both).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', both).execute();
  });

  describe('the person a task is about', () => {
    it('is saved, and named in the list and on the task', async () => {
      const task = await controller.addTask({ name: 'Call back', person_id: people['named'] }, auth);
      const listed = await controller.getAllTasks(auth, { filterModel: { person_id: { value: people['named'] } } });
      expect(listed.rows).toEqual([expect.objectContaining({ name: 'Call back', person_name: 'Amira' })]);
      expect(await controller.getTask({ tenant_id: tenantId, id: String(task?.id) })).toMatchObject({
        person_id: people['named'],
        person_name: 'Amira',
      });
    });

    it('is named by the email address when they have no name', async () => {
      const id = await addTask({ person_id: people['emailOnly'] });
      expect(await controller.getTask({ tenant_id: tenantId, id })).toMatchObject({
        person_name: `only-${tenantId}@example.com`,
      });
    });

    it('is found by searching for their name', async () => {
      await addTask({ name: 'Send the lawn sign', person_id: people['named'] });
      const found = await controller.getAllTasks(auth, { searchStr: 'amir' });
      expect(found.rows.map((row) => (row as { name?: unknown }).name)).toContain('Send the lawn sign');
    });

    it('is refused on create and on update when they are in another workspace', async () => {
      const refusal = /not in this workspace/;
      await expect(controller.addTask({ name: 'X', person_id: people['foreign'] }, auth)).rejects.toThrow(refusal);
      const id = await addTask({});
      await expect(controller.updateTask(id, { person_id: people['foreign'] }, auth)).rejects.toThrow(refusal);
      expect((await taskById(id)).person_id).toBeNull();
    });

    it('can be taken off a task', async () => {
      const id = await addTask({ person_id: people['named'] });
      await controller.updateTask(id, { person_id: null }, auth);
      expect((await taskById(id)).person_id).toBeNull();
    });
  });

  describe('changing several tasks', () => {
    it('assigns them, tells the assignee once, and writes each history', async () => {
      const mail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as any);
      const ids = [await addTask({ name: 'One' }), await addTask({ name: 'Two' })];
      expect(await controller.updateTasks({ ids, data: { assigned_to: colleagueId } }, auth)).toEqual({ updated: 2 });

      for (const id of ids) {
        expect(String((await taskById(id)).assigned_to)).toBe(colleagueId);
        expect(await history(id)).toEqual([
          expect.objectContaining({
            activity: 'assign',
            metadata: expect.objectContaining({ assigned_to_name: 'Sam Lee' }),
          }),
        ]);
      }
      const notices = await db.selectFrom('notifications').selectAll().where('user_id', '=', colleagueId).execute();
      expect(notices).toEqual([expect.objectContaining({ message: 'You have been assigned 2 tasks', link: '/tasks' })]);
      expect(mail).toHaveBeenCalledTimes(1);
      expect(mail.mock.calls[0]?.[0]).toMatchObject({ subject: '2 new tasks assigned', tenant_id: tenantId });
    });

    it('completes them, and does not write history for one that was done already', async () => {
      const [open, done] = [await addTask({}), await addTask({ status: 'done' })];
      expect(await controller.updateTasks({ ids: [open, done], data: { status: 'done' } }, auth)).toEqual({
        updated: 2,
      });
      expect((await taskById(open)).status).toBe('done');
      expect(await history(open)).toHaveLength(1);
      expect(await history(done)).toHaveLength(0);
    });

    it('sets and removes the due date', async () => {
      const id = await addTask({});
      const due_at = new Date('2026-12-30T00:00:00.000Z');
      await controller.updateTasks({ ids: [id], data: { due_at } }, auth);
      expect((await taskById(id)).due_at).toEqual(due_at);
      await controller.updateTasks({ ids: [id], data: { due_at: null } }, auth);
      expect((await taskById(id)).due_at).toBeNull();
      expect((await history(id)).map((entry) => entry.metadata.action)).toEqual(['change_due_date', 'change_due_date']);
    });

    it('leaves alone a task that was archived meanwhile, and one of another workspace', async () => {
      const archived = await addTask({ status: 'archived' });
      const foreign = await addTask({ tenant_id: otherTenantId });
      const open = await addTask({});
      const result = await controller.updateTasks({ ids: [archived, foreign, open], data: { status: 'done' } }, auth);
      expect(result).toEqual({ updated: 1 });
      expect((await taskById(archived)).status).toBe('archived');
      expect((await taskById(foreign)).status).toBe('todo');
    });

    it('refuses an assignee of another workspace and changes nothing', async () => {
      const id = await addTask({});
      await expect(controller.updateTasks({ ids: [id], data: { assigned_to: strangerId } }, auth)).rejects.toThrow(
        /not a member/,
      );
      expect((await taskById(id)).assigned_to).toBeNull();
    });
  });
});
