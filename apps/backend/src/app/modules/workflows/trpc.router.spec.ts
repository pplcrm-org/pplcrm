import { vi, describe, it, expect, beforeEach } from 'vitest';
import { WorkflowsRouter } from './trpc.router';
import { WorkflowsController } from './controller';
import { BaseRepository } from '../../lib/base.repo';

function mockAuthDb() {
  const mockQB: any = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    // Single shared row for every mocked read: authusers (role/verified), sessions, and the
    // plan-gate's tenants read (subscription_plan) all resolve from it.
    executeTakeFirst: vi.fn().mockResolvedValue({ role: 'owner', verified: true, subscription_plan: 'movement' }),
  };
  vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue({
    selectFrom: vi.fn().mockReturnValue(mockQB),
  } as any);
}

const auth = { tenant_id: '1', user_id: '1', session_id: 's1', role: 'owner', campaign_id: null };

describe('WorkflowsRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('should reject getById with a non-numeric id', async () => {
    const caller = WorkflowsRouter.createCaller({ auth } as any);
    await expect(caller.getById('bad-id')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('should reject add when the name is empty', async () => {
    const caller = WorkflowsRouter.createCaller({ auth } as any);
    await expect(caller.add({ name: '' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('should reject add when trigger_type is not a recognized value', async () => {
    const caller = WorkflowsRouter.createCaller({ auth } as any);
    await expect(caller.add({ name: 'Bad Trigger', trigger_type: 'not_a_trigger' as any })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('passes an update through with only the fields the caller sent', async () => {
    // The update schema used to add status: 'draft' and trigger_type: 'manual' to every update that
    // did not mention them, which would have switched an active automation off on a rename.
    const spy = vi.spyOn(WorkflowsController.prototype, 'update').mockResolvedValue({ id: '2' } as any);

    const caller = WorkflowsRouter.createCaller({ auth } as any);
    await caller.update({ id: '2', data: { name: 'Renamed Workflow' } });

    expect(spy.mock.calls[0][0].row).toEqual({ name: 'Renamed Workflow', updatedby_id: '1' });
  });

  it('addWithSteps passes the settings with JSON columns as text, and the steps', async () => {
    const spy = vi.spyOn(WorkflowsController.prototype, 'addWithSteps').mockResolvedValue({ id: '3' });

    const caller = WorkflowsRouter.createCaller({ auth } as any);
    const result = await caller.addWithSteps({
      workflow: { name: 'New Workflow', exit_conditions: ['donated'] },
      steps: [{ kind: 'send_email', subject: 'Step 1' }],
    });

    expect(spy).toHaveBeenCalledWith(
      {
        name: 'New Workflow',
        trigger_type: 'manual',
        status: 'draft',
        exit_conditions: '["donated"]',
        tenant_id: '1',
        createdby_id: '1',
        updatedby_id: '1',
      },
      [expect.objectContaining({ kind: 'send_email', subject: 'Step 1' })],
      '1',
    );
    expect(result).toEqual({ id: '3' });
  });

  it('updateWithSteps passes only the settings the caller sent, and the steps', async () => {
    const spy = vi.spyOn(WorkflowsController.prototype, 'updateWithSteps').mockResolvedValue({ success: true });

    const caller = WorkflowsRouter.createCaller({ auth } as any);
    await caller.updateWithSteps({ workflowId: '2', workflow: { name: 'Renamed' }, steps: [] });

    expect(spy).toHaveBeenCalledWith(
      { tenant_id: '1', id: '2', row: { name: 'Renamed', updatedby_id: '1' } },
      [],
      '1',
      { confirmRemoveAll: false },
    );
  });

  it('tells saveSteps that removing every step is confirmed only when the request says so', async () => {
    const spy = vi.spyOn(WorkflowsController.prototype, 'saveSteps').mockResolvedValue({ success: true } as any);
    const caller = WorkflowsRouter.createCaller({ auth } as any);

    await caller.saveSteps({ workflowId: '2', steps: [] });
    await caller.saveSteps({ workflowId: '2', steps: [], confirm_remove_all: false });
    await caller.saveSteps({ workflowId: '2', steps: [], confirm_remove_all: true });

    expect(spy.mock.calls.map((call) => call[4])).toEqual([
      { confirmRemoveAll: false },
      { confirmRemoveAll: false },
      { confirmRemoveAll: true },
    ]);
  });

  it('should reject saveSteps when confirm_remove_all is not a boolean', async () => {
    const caller = WorkflowsRouter.createCaller({ auth } as any);
    await expect(
      caller.saveSteps({ workflowId: '2', steps: [], confirm_remove_all: 'yes' as any }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('should reject saveSteps when a step has a negative delay', async () => {
    const caller = WorkflowsRouter.createCaller({ auth } as any);
    await expect(
      caller.saveSteps({ workflowId: '2', steps: [{ kind: 'wait' as const, delay_days: -1 }] }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
