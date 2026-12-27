import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { TaskCommentsRepo } from './repositories/task-comments.repo';
import { TasksRouter } from './trpc.router';

const db = BaseRepository.dbInstance;
const HOUR_MS = 60 * 60 * 1000;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);

type Context = Parameters<typeof TasksRouter.createCaller>[0];

/**
 * Item 301: every comment on a task failed, because the row left out who created and last changed it,
 * which the table requires. Runs against the database, since a mocked one accepts any row.
 */
describe('what a user adds on a task page', () => {
  const [tenantId, userId] = [rand(), rand()];
  const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  const token = `task-page-${rand()}`;
  // Only the parts of the request context these procedures read.
  const tasks = TasksRouter.createCaller({
    auth: { tenant_id: tenantId, user_id: userId, session_id: token },
  } as unknown as Context);
  let taskId: string;

  const mentionJobs = () =>
    db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', tenantId)
      .execute()
      .then((rows) => rows.map((row) => (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload)));

  const activity = () =>
    db
      .selectFrom('user_activity')
      .select(['activity', 'entity', 'entity_id', 'metadata'])
      .where('tenant_id', '=', tenantId)
      .execute();

  beforeAll(async () => {
    await db.insertInto('tenants').values({ id: tenantId, name: 'Task page' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...audit,
        id: userId,
        email: `task-page-${userId}@example.com`,
        password: 'not-a-real-hash',
        first_name: 'Tia',
        role: 'user',
        verified: true,
      })
      .execute();
    await db
      .insertInto('sessions')
      .values({
        session_id: hashToken(token),
        user_id: userId,
        tenant_id: tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + HOUR_MS),
      })
      .execute();
  });

  beforeEach(async () => {
    const task = await db
      .insertInto('tasks')
      .values({ ...audit, name: 'Print the signs', status: 'todo' })
      .returning('id')
      .executeTakeFirstOrThrow();
    taskId = String(task.id);
  });

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    for (const table of ['background_jobs', 'user_activity', 'tasks', 'sessions', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('stores a comment under its author, records it on the task, and queues the notices to people named in it', async () => {
    await tasks.addComment({ task_id: taskId, comment: 'Ready, @sam' });

    expect(await tasks.getComments(taskId)).toEqual([
      expect.objectContaining({
        comment: 'Ready, @sam',
        author_id: userId,
        createdby_id: userId,
        updatedby_id: userId,
      }),
    ]);
    // One line in the activity feed. The general "create" row has no name and reads "created a new #12".
    expect(await activity()).toEqual([
      {
        activity: 'update',
        entity: 'tasks',
        entity_id: taskId,
        metadata: expect.objectContaining({ action: 'add_comment' }),
      },
    ]);
    expect(await mentionJobs()).toEqual([
      expect.objectContaining({ type: 'process_mentions', commentText: 'Ready, @sam', authorId: userId }),
    ]);
  });

  it('stores nothing when the notices cannot be queued, so sending the comment again does not store it twice', async () => {
    vi.spyOn(TaskCommentsRepo.prototype, 'enqueueMentionsJob').mockRejectedValueOnce(new Error('no job'));
    await expect(tasks.addComment({ task_id: taskId, comment: 'Not queued' })).rejects.toThrow();
    expect(await tasks.getComments(taskId)).toEqual([]);
  });

  it('stores a subtask and a link under the user who added them', async () => {
    await tasks.addSubtask({ task_id: taskId, name: 'Buy paper' });
    await tasks.addAttachment({ task_id: taskId, filename: 'Sign artwork', url: 'https://files.example.org/sign.pdf' });

    const by = { createdby_id: userId, updatedby_id: userId };
    expect(await tasks.getSubtasks(taskId)).toEqual([
      expect.objectContaining({ ...by, name: 'Buy paper', status: 'todo' }),
    ]);
    expect(await tasks.getAttachments(taskId)).toEqual([
      expect.objectContaining({
        ...by,
        filename: 'Sign artwork',
        url: 'https://files.example.org/sign.pdf',
        content_type: null,
        size_bytes: null,
      }),
    ]);
  });

  describe('the order of the subtasks', () => {
    const addTask = async (): Promise<string> =>
      String(
        (
          await db
            .insertInto('tasks')
            .values({ ...audit, name: 'Another task', status: 'todo' })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id,
      );
    const addSubtask = async (task_id: string, name: string): Promise<string> =>
      String(
        (
          await db
            .insertInto('task_subtasks')
            .values({ ...audit, task_id, name })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id,
      );
    const names = async (task_id: string): Promise<unknown[]> =>
      (await tasks.getSubtasks(task_id)).map((subtask) => subtask.name);

    it('is the one that was dragged, also the second time', async () => {
      const [a, b, c] = [await addSubtask(taskId, 'A'), await addSubtask(taskId, 'B'), await addSubtask(taskId, 'C')];
      await tasks.reorderSubtasks({ task_id: taskId, ids: [c, a, b] });
      expect(await names(taskId)).toEqual(['C', 'A', 'B']);
      await tasks.reorderSubtasks({ task_id: taskId, ids: [b, c, a] });
      expect(await names(taskId)).toEqual(['B', 'C', 'A']);
    });

    it('stays as it was when one of them belongs to another task or is gone', async () => {
      const [a, b] = [await addSubtask(taskId, 'A'), await addSubtask(taskId, 'B')];
      const foreign = await addSubtask(await addTask(), 'Foreign');
      for (const stranger of [foreign, '1']) {
        await expect(tasks.reorderSubtasks({ task_id: taskId, ids: [b, stranger, a] })).rejects.toMatchObject({
          code: 'NOT_FOUND',
        });
      }
      expect(await names(taskId)).toEqual(['A', 'B']);
    });
  });

  it.each(['', 'files.example.org/sign.pdf', 'javascript:alert(1)', 'ftp://files.example.org/sign.pdf'])(
    'refuses a link to %j and stores nothing',
    async (url) => {
      await expect(tasks.addAttachment({ task_id: taskId, filename: 'Sign artwork', url })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      expect(await tasks.getAttachments(taskId)).toEqual([]);
    },
  );
});
