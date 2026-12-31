import { vi, describe, it, expect, beforeEach } from 'vitest';
import { TeamsRouter } from './trpc.router';
import { TeamsController } from './controller';
import { BaseRepository } from '../../lib/base.repo';

function mockAuthDb() {
  const mockQB: any = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    // Single shared row for every mocked read: authusers (role/verified), sessions, and the
    // plan-gate's tenants read (subscription_plan) all resolve from it.
    executeTakeFirst: vi.fn().mockResolvedValue({
      role: 'owner',
      verified: true,
      subscription_plan: 'movement',
      campaign_addon_status: 'active',
    }),
  };
  vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue({
    selectFrom: vi.fn().mockReturnValue(mockQB),
  } as any);
}

function caller() {
  return TeamsRouter.createCaller({
    auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
  } as any);
}

describe('TeamsRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('should throw a validation error for a non-numeric team id', async () => {
    const spy = vi.spyOn(TeamsController.prototype, 'getById').mockResolvedValue({} as any);
    await expect(caller().getById('not-a-number')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('should reject add with an empty team name', async () => {
    const spy = vi.spyOn(TeamsController.prototype, 'addTeam').mockResolvedValue({} as any);
    await expect(caller().add({ name: '' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });
});
