import { vi, describe, it, expect, beforeEach } from 'vitest';
import { SettingsRouter } from './trpc.router';
import { BaseRepository } from '../../lib/base.repo';

function mockAuthDb(role: string) {
  const mockQB: any = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    executeTakeFirst: vi.fn().mockResolvedValue({ role, verified: true }),
  };
  vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue({
    selectFrom: vi.fn().mockReturnValue(mockQB),
  } as any);
}

const auth = { tenant_id: '1', user_id: '1', session_id: 's1', role: 'owner', campaign_id: null };

describe('SettingsRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb('owner');
  });

  it('should reject upsert with an empty entries array', async () => {
    const caller = SettingsRouter.createCaller({ auth } as any);
    await expect(caller.upsert({ entries: [] })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('should reject requestEmailVerification with an invalid email', async () => {
    const caller = SettingsRouter.createCaller({ auth } as any);
    await expect(caller.requestEmailVerification({ email: 'not-an-email' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  // The settings router used to carry its own scheduleTenantDeletion / cancelTenantDeletion
  // procedures. They had no callers: the account page and the cancel-deletion page both call the
  // auth router's versions, which additionally email the cancel link. The duplicates were removed
  // so the two could not drift apart, and the test that exercised them went with them.

  it('should reject addVerifiedDomain with an empty domain', async () => {
    const caller = SettingsRouter.createCaller({ auth } as any);
    await expect(caller.addVerifiedDomain({ domain: '' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
