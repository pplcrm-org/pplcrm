import { vi, describe, it, expect, beforeEach } from 'vitest';
import { TasksRouter } from './trpc.router';
import { TasksController } from './controller';
import { BaseRepository } from '../../lib/base.repo';

function mockAuthDb() {
  const mockQB: any = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    executeTakeFirst: vi.fn().mockResolvedValue({ role: 'owner', verified: true }),
  };
  vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue({
    selectFrom: vi.fn().mockReturnValue(mockQB),
  } as any);
}

describe('TasksRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('should allow updating task with assigned_to as a valid numeric string', async () => {
    const mockTask = { id: '1', name: 'Task 1', assigned_to: '3' };
    const spy = vi.spyOn(TasksController.prototype, 'updateTask').mockResolvedValue(mockTask as any);

    const caller = TasksRouter.createCaller({
      auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
    } as any);

    const result = await caller.update({
      id: '1',
      data: { assigned_to: '3' },
    });

    expect(spy).toHaveBeenCalledWith('1', { assigned_to: '3' }, expect.any(Object));
    expect(result).toEqual(mockTask);
  });

  it('should allow updating task with assigned_to as null (unassign)', async () => {
    const mockTask = { id: '1', name: 'Task 1', assigned_to: null };
    const spy = vi.spyOn(TasksController.prototype, 'updateTask').mockResolvedValue(mockTask as any);

    const caller = TasksRouter.createCaller({
      auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
    } as any);

    const result = await caller.update({
      id: '1',
      data: { assigned_to: null },
    });

    expect(spy).toHaveBeenCalledWith('1', { assigned_to: null }, expect.any(Object));
    expect(result).toEqual(mockTask);
  });

  it('should throw validation error when assigned_to is an invalid format (non-digits)', async () => {
    const updateSpy = vi.spyOn(TasksController.prototype, 'updateTask').mockResolvedValue({} as any);
    const caller = TasksRouter.createCaller({
      auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
    } as any);

    await expect(
      caller.update({
        id: '1',
        data: { assigned_to: 'abc' },
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('should reject a reorder with no columns, empty ids, too many columns, or a non-board status', async () => {
    const reorderSpy = vi.spyOn(TasksController.prototype, 'reorderTasks').mockResolvedValue({} as any);
    const caller = TasksRouter.createCaller({
      auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
    } as any);

    await expect(caller.reorder({ columns: [] } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(caller.reorder({ columns: [{ status: 'todo', ids: [] }] } as any)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    await expect(
      caller.reorder({
        columns: [
          { status: 'todo', ids: ['1'] },
          { status: 'done', ids: ['2'] },
          { status: 'waiting', ids: ['3'] },
        ],
      } as any),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(caller.reorder({ columns: [{ status: 'archived', ids: ['1'] }] } as any)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(reorderSpy).not.toHaveBeenCalled();
  });
});
