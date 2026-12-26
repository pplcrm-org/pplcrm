import { vi, describe, it, expect, beforeEach } from 'vitest';
import { VolunteerRouter } from './trpc.router';
import { VolunteerEventsController } from './controller';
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

const AUTH = { tenant_id: '10', user_id: '20', session_id: 's1' };

function validAddEventInput(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Park Cleanup',
    slug: 'park-cleanup',
    start_time: '2030-01-01T10:00:00.000Z',
    end_time: '2030-01-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('VolunteerRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('rejects getById with an invalid id format', async () => {
    const caller = VolunteerRouter.createCaller({ auth: AUTH } as any);
    const spy = vi.spyOn(VolunteerEventsController.prototype, 'getOneById').mockResolvedValue({} as any);
    await expect(caller.getById('bad-id')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects add with an invalid slug', async () => {
    const caller = VolunteerRouter.createCaller({ auth: AUTH } as any);
    const spy = vi.spyOn(VolunteerEventsController.prototype, 'addEvent').mockResolvedValue({} as any);
    await expect(caller.add(validAddEventInput({ slug: 'Not A Slug' }))).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects signupVolunteer with a missing person_id', async () => {
    const caller = VolunteerRouter.createCaller({ auth: AUTH } as any);
    const spy = vi.spyOn(VolunteerEventsController.prototype, 'signupVolunteer').mockResolvedValue({} as any);
    await expect(caller.signupVolunteer({ event_id: '1' } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(spy).not.toHaveBeenCalled();
  });
});
