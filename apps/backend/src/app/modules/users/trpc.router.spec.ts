import { vi, describe, it, expect, beforeEach } from 'vitest';
import { UsersRouter } from './trpc.router';
import { AuthController } from '../auth/controller';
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

function caller() {
  return UsersRouter.createCaller({
    auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
  } as any);
}

describe('UsersRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('should reject getProfileById with a non-numeric id', async () => {
    const spy = vi.spyOn(AuthController.prototype, 'getUserById').mockResolvedValue({} as any);
    await expect(caller().getProfileById('abc')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('should reject updateUserProfile with an invalid email', async () => {
    const spy = vi.spyOn(AuthController.prototype, 'updateUser').mockResolvedValue({} as any);
    await expect(caller().updateUserProfile({ id: '2', data: { email: 'not-an-email' } })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(spy).not.toHaveBeenCalled();
  });
});
