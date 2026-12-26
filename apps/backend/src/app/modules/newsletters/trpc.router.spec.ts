import { vi, describe, it, expect, beforeEach } from 'vitest';
import { NewslettersRouter } from './trpc.router';
import { NewslettersController } from './controller';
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

describe('NewslettersRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('should reject getById with a non-numeric id', async () => {
    const caller = NewslettersRouter.createCaller({ auth } as any);
    await expect(caller.getById('abc')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('should call add on the controller with tenant/creator metadata attached', async () => {
    const mockCreated = { id: '10', name: 'Winter Update' };
    const spy = vi.spyOn(NewslettersController.prototype, 'add').mockResolvedValue(mockCreated as any);

    const caller = NewslettersRouter.createCaller({ auth } as any);
    const result = await caller.add({ name: 'Winter Update' });

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Winter Update',
        tenant_id: '1',
        createdby_id: '1',
        updatedby_id: '1',
      }),
    );
    expect(result).toEqual(mockCreated);
  });

  it('should call update on the controller', async () => {
    const mockUpdated = { id: '3', name: 'Updated Name' };
    const spy = vi.spyOn(NewslettersController.prototype, 'update').mockResolvedValue(mockUpdated as any);

    const caller = NewslettersRouter.createCaller({ auth } as any);
    const result = await caller.update({ id: '3', data: { name: 'Updated Name' } });

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: '1',
        id: '3',
        row: expect.objectContaining({ name: 'Updated Name', updatedby_id: '1' }),
      }),
      { skipActivity: false },
    );
    expect(result).toEqual(mockUpdated);
  });

  it('keeps an autosave out of the activity log', async () => {
    const spy = vi.spyOn(NewslettersController.prototype, 'update').mockResolvedValue({ id: '3' } as any);

    const caller = NewslettersRouter.createCaller({ auth } as any);
    await caller.update({ id: '3', data: { name: 'Draft' }, autosave: true });

    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ id: '3' }), { skipActivity: true });
  });

  it('passes on when the page loaded the newsletter, and that it is sent next', async () => {
    const spy = vi.spyOn(NewslettersController.prototype, 'update').mockResolvedValue({ id: '3' } as any);
    const loadedAt = new Date('2026-12-20T10:00:00.123Z');

    const caller = NewslettersRouter.createCaller({ auth } as any);
    await caller.update({ id: '3', data: { name: 'Draft' }, loadedAt, beforeSend: true });

    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ id: '3' }), {
      skipActivity: false,
      loadedAt,
      beforeSend: true,
    });
  });

  // MAIL-3: the status decides whether `send` may claim a newsletter, so a client may only ever
  // ask for the two statuses the composer writes. Everything else is refused at the input schema,
  // before the controller runs.
  it.each(['queuing', 'sending', 'sent', 'paused', 'archived'])(
    'should reject update with the server-owned status %s before reaching the controller',
    async (status) => {
      const spy = vi.spyOn(NewslettersController.prototype, 'update').mockResolvedValue({ id: '3' } as any);

      const caller = NewslettersRouter.createCaller({ auth } as any);
      await expect(caller.update({ id: '3', data: { status } as any })).rejects.toMatchObject({ code: 'BAD_REQUEST' });

      expect(spy).not.toHaveBeenCalled();
    },
  );

  it.each(['sent', 'paused'])('should reject add with the server-owned status %s', async (status) => {
    const spy = vi.spyOn(NewslettersController.prototype, 'add').mockResolvedValue({ id: '9' } as any);

    const caller = NewslettersRouter.createCaller({ auth } as any);
    await expect(caller.add({ name: 'Winter Update', status } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(spy).not.toHaveBeenCalled();
  });

  it('should pass the statuses the composer sets through to the controller', async () => {
    const spy = vi.spyOn(NewslettersController.prototype, 'update').mockResolvedValue({ id: '3' } as any);

    const caller = NewslettersRouter.createCaller({ auth } as any);
    await caller.update({ id: '3', data: { status: 'draft' } });
    await caller.update({ id: '3', data: { status: 'scheduled', send_date: new Date(Date.now() + 3_600_000) } });

    expect(spy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ row: expect.objectContaining({ status: 'draft' }) }),
      { skipActivity: false },
    );
    expect(spy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ row: expect.objectContaining({ status: 'scheduled' }) }),
      { skipActivity: false },
    );
  });

  it('should not add a status to an update that did not send one', async () => {
    // The update schema used to default `status` to 'draft', so renaming a sent newsletter
    // through the API also moved it back to draft.
    const spy = vi.spyOn(NewslettersController.prototype, 'update').mockResolvedValue({ id: '3' } as any);

    const caller = NewslettersRouter.createCaller({ auth } as any);
    await caller.update({ id: '3', data: { name: 'Updated Name' } });

    const row = (spy.mock.calls[0]?.[0] as { row: Record<string, unknown> }).row;
    expect(row).not.toHaveProperty('status');
  });

  it('should reject getReport with a non-numeric id', async () => {
    const caller = NewslettersRouter.createCaller({ auth } as any);
    await expect(caller.getReport('bad-id')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
