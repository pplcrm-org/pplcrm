import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload, UpdateTaskType } from '../../../../../../libs/common/src';
import { AddTaskObj, UpdateTaskObj } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { TasksController } from './controller';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/** C6:CORE-1. The input goes through the schema of the endpoint, which used to drop the null. */
describe('changing the due date of a task', () => {
  const db = BaseRepository.dbInstance;
  const controller = new TasksController();
  const tenantId = rand();
  const userId = rand();
  const auth: IAuthKeyPayload = { tenant_id: tenantId, user_id: userId, session_id: 's', name: 'Core Owner' };
  const due = new Date('2027-01-15T00:00:00.000Z');

  beforeAll(async () => {
    await db.insertInto('tenants').values({ id: tenantId, name: 'Due dates' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        createdby_id: userId,
        updatedby_id: userId,
        email: `due-${userId}@example.com`,
        password: 'x',
        first_name: 'Core',
        last_name: 'Owner',
        verified: true,
        role: 'owner',
      })
      .execute();
  });

  afterAll(async () => {
    for (const table of ['user_activity', 'background_jobs', 'tasks', 'teams', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const addTask = async (due_at: Date | null): Promise<string> => {
    const task = await controller.addTask(AddTaskObj.parse({ name: `Task ${rand()}`, details: 'd', due_at }), auth);
    return String(task?.id);
  };
  const update = (id: string, data: unknown): Promise<unknown> =>
    controller.updateTask(id, UpdateTaskObj.parse(data) as UpdateTaskType, auth);
  const stored = (id: string) =>
    db
      .selectFrom('tasks')
      .select(['due_at', 'completed_at'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  /** The metadata of each entry in the history that was made by an update. */
  const history = async (id: string): Promise<Record<string, unknown>[]> => {
    const rows = await db
      .selectFrom('user_activity')
      .select('metadata')
      .where('tenant_id', '=', tenantId)
      .where('entity', '=', 'tasks')
      .where('entity_id', '=', id)
      .where('activity', '=', 'update')
      .orderBy('id')
      .execute();
    return rows.map((row) => (row.metadata ?? {}) as Record<string, unknown>);
  };

  it.each([null, ''])('removes the date when it is %j, and says so in the history', async (due_at) => {
    const id = await addTask(due);
    await update(id, { due_at });

    expect((await stored(id)).due_at).toBeNull();
    expect(await history(id)).toEqual([
      expect.objectContaining({
        action: 'change_due_date',
        due_at: null,
        changes: { due_at: { from: due.toISOString(), to: null } },
      }),
    ]);
  });

  it('control: moves the date, and says so in the history', async () => {
    const id = await addTask(due);
    await update(id, { due_at: '2027-02-01' });

    expect((await stored(id)).due_at?.toISOString()).toBe('2027-02-01T00:00:00.000Z');
    expect(await history(id)).toEqual([
      expect.objectContaining({ action: 'change_due_date', due_at: '2027-02-01T00:00:00.000Z' }),
    ]);
  });

  it('writes nothing in the history when the date stays the same', async () => {
    const dated = await addTask(due);
    await update(dated, { due_at: '2027-01-15' });
    expect(await history(dated)).toEqual([]);

    const undated = await addTask(null);
    await update(undated, { due_at: null });
    expect(await history(undated)).toEqual([]);
  });

  it('does not call another change a due date change when the same date is sent with it', async () => {
    const id = await addTask(due);
    await update(id, { due_at: '2027-01-15', details: 'new' });

    const [entry, ...more] = await history(id);
    expect(more).toEqual([]);
    expect(entry?.['action']).toBeUndefined();
    expect(entry?.['changes']).toEqual({ details: { from: 'd', to: 'new' } });
  });

  it('leaves the date alone when it is not sent', async () => {
    const id = await addTask(due);
    await update(id, { status: 'in_progress' });
    expect((await stored(id)).due_at?.toISOString()).toBe(due.toISOString());
  });

  it('removes the completion time when it is null', async () => {
    const id = await addTask(due);
    await update(id, { completed_at: '2027-01-10T12:00:00.000Z' });
    expect((await stored(id)).completed_at).not.toBeNull();
    await update(id, { completed_at: null });
    expect((await stored(id)).completed_at).toBeNull();
  });

  it('logs a change of team with the name of the team', async () => {
    const team = await db
      .insertInto('teams')
      .values({ tenant_id: tenantId, name: 'Door team', createdby_id: userId, updatedby_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    const id = await addTask(null);

    await update(id, { team_id: team.id });

    expect((await history(id)).at(-1)?.['changes']).toEqual({
      team_id: { from: null, to: team.id, from_name: null, to_name: 'Door team' },
    });
  });
});
