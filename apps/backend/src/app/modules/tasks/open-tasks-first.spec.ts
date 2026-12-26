import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload, getAllOptionsType } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { TasksController } from './controller';

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);

/**
 * P1:FE-7. The Tasks list and the board load a limited number of tasks. Whatever does not fit must
 * be the closed tasks first, then the oldest ones.
 */
describe('a limited load of tasks', () => {
  const controller = new TasksController();
  const [tenantId, otherTenantId, userId] = [rand(), rand(), rand()];
  const auth = { tenant_id: tenantId, user_id: userId, role: 'owner', name: 'T', session_id: 's' } as IAuthKeyPayload;
  /** The order they are made in, so also the order of their ids. */
  const TASKS = [
    { name: 'old done', status: 'done', position: 0 },
    { name: 'old open', status: 'todo', position: 0, due_at: new Date(Date.UTC(2026, 1, 2)) },
    { name: 'dragged down', status: 'waiting', position: 7 },
    { name: 'new done', status: 'done', position: 0, due_at: new Date(Date.UTC(2026, 0, 2)) },
    { name: 'new open', status: 'in_progress', position: 0, due_at: new Date(Date.UTC(2026, 1, 9)) },
    { name: 'archived', status: 'archived', position: 0 },
  ];

  const names = async (options: getAllOptionsType): Promise<unknown[]> =>
    (await controller.getAllTasks(auth, options)).rows.map((row) => (row as { name?: unknown }).name);
  const byList: getAllOptionsType = {
    sortModel: [
      { colId: 'open_first', sort: 'asc' },
      { colId: 'due_at', sort: 'asc' },
      { colId: 'created_at', sort: 'desc' },
    ],
  };
  const byBoard: getAllOptionsType = {
    sortModel: [
      { colId: 'open_first', sort: 'asc' },
      { colId: 'position', sort: 'asc' },
      { colId: 'created_at', sort: 'desc' },
    ],
  };

  beforeAll(async () => {
    for (const id of [tenantId, otherTenantId]) {
      await db.insertInto('tenants').values({ id, name: 'Tasks' }).execute();
    }
    const by = { createdby_id: userId, updatedby_id: userId };
    const password = 'x';
    await db
      .insertInto('authusers')
      .values({ ...by, tenant_id: tenantId, id: userId, email: `t-${userId}@example.com`, password, first_name: 'T' })
      .execute();
    for (const [index, task] of TASKS.entries()) {
      const created_at = new Date(Date.UTC(2026, 0, index + 1));
      await db
        .insertInto('tasks')
        .values({ ...by, ...task, tenant_id: tenantId, created_at })
        .execute();
    }
    await db
      .insertInto('tasks')
      .values({ ...by, tenant_id: otherTenantId, name: 'of another workspace', status: 'todo' })
      .execute();
  });

  afterAll(async () => {
    for (const table of ['tasks', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', 'in', [tenantId, otherTenantId]).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', [tenantId, otherTenantId]).execute();
  });

  it('gives the list the open tasks that are due first, undated ones last, before the closed ones', async () => {
    expect(await names({ ...byList, limit: 2 })).toEqual(['old open', 'new open']);
    expect(await names(byList)).toEqual(['old open', 'new open', 'dragged down', 'new done', 'old done']);
  });

  it('gives the board the top of its columns before the cards further down', async () => {
    expect(await names({ ...byBoard, limit: 2 })).toEqual(['new open', 'old open']);
    expect(await names(byBoard)).toEqual(['new open', 'old open', 'dragged down', 'new done', 'old done']);
  });

  it('still counts every task that is not archived', async () => {
    expect((await controller.getAllTasks(auth, { ...byList, limit: 2 })).count).toBe(5);
  });

  it('counts as overdue the open tasks due before the date it is for the user', async () => {
    const overdue = async (today: string): Promise<number> => (await controller.getSummaryCounts(auth, today)).overdue;
    expect(await overdue('2026-02-02')).toBe(0);
    expect(await overdue('2026-02-03')).toBe(1);
    expect(await overdue('2026-02-10')).toBe(2);
  });

  it('control: other requests keep their order', async () => {
    expect(await names({})).toEqual(['old done', 'old open', 'dragged down', 'new done', 'new open']);
    expect(await names({ sortModel: [{ colId: 'name', sort: 'asc' }] })).toEqual([
      'dragged down',
      'new done',
      'new open',
      'old done',
      'old open',
    ]);
  });

  it('counts the open tasks of the workspace: all, those of the user, and those of nobody', async () => {
    const mine = await db
      .updateTable('tasks')
      .set({ assigned_to: userId })
      .where('tenant_id', '=', tenantId)
      .where('name', 'in', ['old open', 'new done'])
      .returning('id')
      .execute();
    expect(mine).toHaveLength(2);
    expect(await controller.getSummaryCounts(auth)).toMatchObject({ openTotal: 3, assignedToMe: 1, unassigned: 2 });
    expect(await controller.getSummaryCounts({ ...auth, user_id: rand() })).toMatchObject({
      openTotal: 3,
      assignedToMe: 0,
    });
  });
});
