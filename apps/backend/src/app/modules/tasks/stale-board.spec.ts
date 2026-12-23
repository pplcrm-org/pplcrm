import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { TasksController } from './controller';

/**
 * REVIEW12 D4:1. The task board does not refresh by itself, so a drag sends the cards as they were when
 * the page loaded. It must change the status of the dragged card only.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);

describe('reordering a board that is out of date', () => {
  const controller = new TasksController();
  let tenantId: string;
  let userId: string;
  let ids: [string, string, string];
  let auth: IAuthKeyPayload;

  beforeEach(async () => {
    [tenantId, userId] = [rand(), rand()];
    auth = { tenant_id: tenantId, user_id: userId, role: 'owner', name: 'T', session_id: 's' } as IAuthKeyPayload;
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Board' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id: userId,
        email: `board-${userId}@example.com`,
        password: 'x',
        first_name: 'T',
        verified: true,
      })
      .execute();
    const rows = await db
      .insertInto('tasks')
      .values([0, 1, 2].map((position) => ({ ...by, name: `T${position}`, status: 'todo', position })))
      .returning('id')
      .execute();
    ids = rows.map((row: { id: unknown }) => String(row.id));
  });

  afterEach(async () => {
    for (const table of ['background_jobs', 'user_activity', 'tasks', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const task = (id: string): Promise<{ status: string; position: number }> =>
    db.selectFrom('tasks').select(['status', 'position']).where('id', '=', id).executeTakeFirst();
  const statusChangesLogged = async (id: string): Promise<number> =>
    (
      await db
        .selectFrom('user_activity')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('entity', '=', 'tasks')
        .where('entity_id', '=', id)
        .execute()
    ).length;

  it('control: a drag to another column moves that card and re-seats both columns', async () => {
    const [a, b, c] = ids;
    const result = await controller.reorderTasks(auth, {
      moved_id: b,
      columns: [
        { status: 'in_progress', ids: [b] },
        { status: 'todo', ids: [c, a] },
      ],
    });
    expect(result).toEqual({ ok: true, updated: 3 });
    expect(await task(b)).toEqual({ status: 'in_progress', position: 0 });
    expect(await task(c)).toEqual({ status: 'todo', position: 0 });
    expect(await task(a)).toEqual({ status: 'todo', position: 1 });
    expect(await statusChangesLogged(b)).toBe(1);
    expect(await statusChangesLogged(a)).toBe(0);
  });

  it.each(['done', 'archived', 'waiting'] as const)(
    'a drag inside a column keeps %s, set by somebody else on another card of it',
    async (status) => {
      const [a, b, c] = ids;
      await controller.updateTask(a, { status }, auth);
      const before = await task(a);
      await controller.reorderTasks(auth, { columns: [{ status: 'todo', ids: [a, c, b] }] });
      expect(await task(a)).toEqual(before);
      expect(await statusChangesLogged(a)).toBe(1);
      expect(await task(c)).toEqual({ status: 'todo', position: 1 });
    },
  );

  it('a drag to another column keeps the status that somebody else gave a card of either column', async () => {
    const [a, b, c] = ids;
    await controller.updateTask(c, { status: 'waiting' }, auth);
    await controller.updateTask(a, { status: 'done' }, auth);
    await controller.reorderTasks(auth, {
      moved_id: b,
      columns: [
        { status: 'waiting', ids: [c, b] },
        { status: 'todo', ids: [a] },
      ],
    });
    expect((await task(b)).status).toBe('waiting');
    expect((await task(c)).status).toBe('waiting');
    expect((await task(a)).status).toBe('done');
  });

  it('a drag to another column wins for the dragged card itself', async () => {
    const [a] = ids;
    await controller.updateTask(a, { status: 'done' }, auth);
    await controller.reorderTasks(auth, { moved_id: a, columns: [{ status: 'waiting', ids: [a] }] });
    expect((await task(a)).status).toBe('waiting');
  });
});
