import { vi, describe, it, expect, beforeEach } from 'vitest';
import { TagsRouter } from './trpc.router';
import { TagsController } from './controller';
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

const auth = { tenant_id: '1', user_id: '1', session_id: 's1', role: 'owner', campaign_id: null };

describe('TagsRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('should reject getById with a non-numeric id', async () => {
    const caller = TagsRouter.createCaller({ auth } as any);
    await expect(caller.getById('bad-id')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('should reject add when the tag name is empty', async () => {
    const caller = TagsRouter.createCaller({ auth } as any);
    await expect(caller.add({ name: '' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('should reject add when the tag color is not a valid hex code', async () => {
    const caller = TagsRouter.createCaller({ auth } as any);
    await expect(caller.add({ name: 'Donor', color: 'red' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  // D5:10: this procedure changed the name of the tag alone, so newsletters, forms and list rules kept
  // the old one, and an exclusion then matched nobody. `rename` changes them all.
  it.each([{ name: 'Renamed' }, { type: 'issue' }])('update refuses %o', async (data) => {
    const spy = vi.spyOn(TagsController.prototype, 'update').mockResolvedValue({ id: '2' } as any);

    const caller = TagsRouter.createCaller({ auth } as any);

    await expect(caller.update({ id: '2', data: data as never })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('should call findByName on the controller with the search term and default type', async () => {
    const mockMatches = [{ name: 'donor' }];
    const spy = vi.spyOn(TagsController.prototype, 'findByName').mockResolvedValue(mockMatches as any);

    const caller = TagsRouter.createCaller({ auth } as any);
    const result = await caller.findByName({ name: 'don' });

    expect(spy).toHaveBeenCalledWith({ name: 'don', type: 'tag' }, auth);
    expect(result).toEqual(mockMatches);
  });

  it('should reject findByName when the search term is too long', async () => {
    const caller = TagsRouter.createCaller({ auth } as any);
    await expect(caller.findByName({ name: 'a'.repeat(101) })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
