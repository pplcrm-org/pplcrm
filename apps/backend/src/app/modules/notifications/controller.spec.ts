import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotificationsController } from './controller';

describe('NotificationsController', () => {
  let controller: NotificationsController;

  beforeEach(() => {
    controller = new NotificationsController();
    vi.restoreAllMocks();
  });

  it('markRead scopes by user_id (not just the enumerable global id) and returns only the id', async () => {
    const auth = { tenant_id: 'tenant-1', user_id: 'user-1' } as any;
    const repoSpy = vi.spyOn((controller as any).repo, 'markRead').mockResolvedValue(undefined as any);
    // Guard the old vulnerable path: markRead must NOT fall back to BaseController.update, which
    // scopes only tenant_id + id and leaks the full row via returningAll.
    const updateSpy = vi.spyOn(controller, 'update');

    const result = await controller.markRead('99', auth);

    // The caller's own user_id is threaded through, so one user can never mark-read — or, via a
    // returning-all update, read — another user's notification (ids are a global bigserial).
    expect(repoSpy).toHaveBeenCalledWith('tenant-1', 'user-1', '99');
    expect(updateSpy).not.toHaveBeenCalled();
    expect(result).toEqual({ id: '99' });
  });
});
