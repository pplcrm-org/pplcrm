import { vi, describe, it, expect, beforeEach } from 'vitest';
import { PersonConnectionsRouter } from './trpc.router';
import { PersonConnectionsController } from './controller';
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
  return PersonConnectionsRouter.createCaller({
    auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
  } as any);
}

describe('PersonConnectionsRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('should reject getForPerson with a non-numeric id', async () => {
    const spy = vi.spyOn(PersonConnectionsController.prototype, 'getForPerson').mockResolvedValue([] as any);
    await expect(caller().getForPerson('abc')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('should reject add with an invalid relation_type', async () => {
    const spy = vi.spyOn(PersonConnectionsController.prototype, 'addConnection').mockResolvedValue({} as any);
    await expect(
      caller().add({ person_id: '1', data: { to_person_id: '2', relation_type: 'not-a-real-type' } as any }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('should reject add with a non-numeric person_id', async () => {
    const spy = vi.spyOn(PersonConnectionsController.prototype, 'addConnection').mockResolvedValue({} as any);
    await expect(
      caller().add({ person_id: 'abc', data: { to_person_id: '2', relation_type: 'colleague' } }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });
});
