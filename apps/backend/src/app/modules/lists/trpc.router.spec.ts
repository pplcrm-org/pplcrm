import { vi, describe, it, expect, beforeEach } from 'vitest';
import { ListsRouter } from './trpc.router';
import { ListsController } from './controller';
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

describe('ListsRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  // Both read paths go through getAllForContext, which materializes the
  // built-in lists (§8) for the context being read before delegating.
  it('should route getAll through getAllForContext', async () => {
    const mockLists = { rows: [{ id: '1', name: 'VIPs' }], count: 1 };
    const spy = vi.spyOn(ListsController.prototype, 'getAllForContext').mockResolvedValue(mockLists as any);

    const caller = ListsRouter.createCaller({ auth } as any);
    const result = await caller.getAll();

    expect(spy).toHaveBeenCalledWith(auth, undefined);
    expect(result).toEqual(mockLists);
  });

  it('should reject getById with a non-numeric id', async () => {
    const caller = ListsRouter.createCaller({ auth } as any);
    await expect(caller.getById('not-an-id')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('should reject add when name is empty', async () => {
    const caller = ListsRouter.createCaller({ auth } as any);
    await expect(caller.add({ name: '', object: 'people' as const })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('should reject deleteMany with an empty array', async () => {
    const caller = ListsRouter.createCaller({ auth } as any);
    await expect(caller.deleteMany([])).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
