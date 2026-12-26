import { vi, describe, it, expect, beforeEach } from 'vitest';
import { MAX_PAGE_SIZE } from '../../../../../../libs/common/src';
import { DashboardRouter } from './trpc.router';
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

describe('DashboardRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('should reject getBreachedEmails when page is less than 1', async () => {
    const caller = DashboardRouter.createCaller({
      auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
    } as any);

    await expect(caller.getBreachedEmails({ page: 0, limit: 20 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('should reject getBreachedTasks when limit is less than 1', async () => {
    const caller = DashboardRouter.createCaller({
      auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
    } as any);

    await expect(caller.getBreachedTasks({ page: 1, limit: 0 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  // `limit` had a floor but no ceiling — the same missing-maximum defect as the list paging
  // fields. The two panels ask for 10 rows each.
  it('should reject a page size above MAX_PAGE_SIZE on both breached endpoints', async () => {
    const caller = DashboardRouter.createCaller({
      auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
    } as any);

    await expect(caller.getBreachedEmails({ page: 1, limit: MAX_PAGE_SIZE + 1 })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    await expect(caller.getBreachedTasks({ page: 1, limit: 10_000_000 })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });
});
