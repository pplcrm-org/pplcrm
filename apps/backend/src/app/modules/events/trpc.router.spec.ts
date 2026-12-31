import { vi, describe, it, expect, beforeEach } from 'vitest';
import { EventsRouter } from './trpc.router';
import { EventsController } from './controller';
import { BaseRepository } from '../../lib/base.repo';

function mockAuthDb() {
  const mockQB: any = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    executeTakeFirst: vi.fn().mockResolvedValue({ role: 'owner', verified: true, subscription_plan: 'grassroots' }),
  };
  vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue({
    selectFrom: vi.fn().mockReturnValue(mockQB),
  } as any);
}

const AUTH = { tenant_id: '10', user_id: '20', session_id: 's1' };

function validAddEventInput(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Community Fair',
    slug: 'community-fair',
    start_time: '2030-01-01T10:00:00.000Z',
    end_time: '2030-01-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('EventsRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('rejects getById with an invalid id format', async () => {
    const caller = EventsRouter.createCaller({ auth: AUTH } as any);
    const spy = vi.spyOn(EventsController.prototype, 'getOneById').mockResolvedValue({} as any);
    await expect(caller.getById('not-an-id')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects add with an invalid slug', async () => {
    const caller = EventsRouter.createCaller({ auth: AUTH } as any);
    const spy = vi.spyOn(EventsController.prototype, 'addEvent').mockResolvedValue({} as any);
    await expect(caller.add(validAddEventInput({ slug: 'Invalid Slug!' }))).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects addRegistration with a missing person_id', async () => {
    const caller = EventsRouter.createCaller({ auth: AUTH } as any);
    const spy = vi.spyOn(EventsController.prototype, 'addRegistration').mockResolvedValue({} as any);
    await expect(caller.addRegistration({ event_id: '1' } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });
});
