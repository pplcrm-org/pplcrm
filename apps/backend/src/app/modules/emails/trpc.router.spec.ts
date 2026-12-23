import { vi, describe, it, expect, beforeEach } from 'vitest';
import { EmailsRouter } from './trpc.router';
import { EmailsController } from './controller';
import { BaseRepository } from '../../lib/base.repo';

function mockAuthDb() {
  const mockQB: any = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    // One shared row for every table: auth reads role/verified; the shared-inbox gate
    // (inboxAccessGate — Grassroots+, fails closed to free) reads subscription_plan and
    // demo_mode_at from the same row, so the plan must be paid or every call is FORBIDDEN.
    executeTakeFirst: vi
      .fn()
      .mockResolvedValue({ role: 'owner', verified: true, subscription_plan: 'movement', demo_mode_at: null }),
  };
  vi.spyOn(BaseRepository, 'dbInstance', 'get').mockReturnValue({
    selectFrom: vi.fn().mockReturnValue(mockQB),
  } as any);
}

describe('EmailsRouter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAuthDb();
  });

  it('should call getFolders on the controller', async () => {
    const mockFolders = [{ id: '1', name: 'Inbox' }];
    const spy = vi.spyOn(EmailsController.prototype, 'getFolders').mockResolvedValue(mockFolders as any);

    const caller = EmailsRouter.createCaller({
      auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
    } as any);
    const result = await caller.getFolders();

    expect(spy).toHaveBeenCalled();
    expect(result).toEqual(mockFolders);
  });

  it('should call getEmailBody on the controller with valid numeric ID', async () => {
    const mockBody = { html: '<p>Hello</p>' };
    const spy = vi.spyOn(EmailsController.prototype, 'getEmailBody').mockResolvedValue(mockBody as any);

    const caller = EmailsRouter.createCaller({
      auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
    } as any);
    const result = await caller.getEmailBody('1');

    // tenant_id, email_id, then the caller identity (user_id + role) for campaign isolation —
    // role comes from the authProcedure middleware's user lookup (mocked to 'owner' above).
    expect(spy).toHaveBeenCalledWith('1', '1', '1', 'owner');
    expect(result).toEqual(mockBody);
  });

  it('should throw validation error for invalid ID format', async () => {
    const caller = EmailsRouter.createCaller({
      auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
    } as any);

    await expect(caller.getEmailBody('e1')).rejects.toThrow();
  });

  it('should call setEmailReadStatus on the controller', async () => {
    const spy = vi
      .spyOn(EmailsController.prototype, 'setEmailReadStatus')
      .mockResolvedValue({ success: true, email_id: '1', is_read: true } as any);

    const caller = EmailsRouter.createCaller({
      auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any,
    } as any);
    const result = await caller.setEmailReadStatus({ id: '1', isRead: true });

    expect(spy).toHaveBeenCalledWith('1', '1', '1', true);
    expect(result).toEqual({ success: true, email_id: '1', is_read: true });
  });

  const caller = () =>
    EmailsRouter.createCaller({ auth: { tenant_id: '1', user_id: '1', session_id: 's1' } as any } as any);

  // REVIEW12, F3:INB-2
  it('deletes for good only when a single delete says so', async () => {
    const spy = vi.spyOn(EmailsController.prototype, 'deleteMany').mockResolvedValue(true);

    await caller().delete('7');
    await caller().delete({ id: '7' });
    await caller().delete({ id: '7', permanent: true });
    await caller().deleteMany(['7']);

    expect(spy.mock.calls.map((call) => call[4]?.permanent ?? false)).toEqual([false, false, true, false]);
    expect(spy.mock.calls.every((call) => call[1].join() === '7')).toBe(true);
  });

  it('moves mail only into Inbox, Spam or Trash', async () => {
    const spy = vi.spyOn(EmailsController.prototype, 'moveToFolder').mockResolvedValue({} as any);
    for (const folderId of ['7', '10', '3', '1']) {
      // Drafts, Outbox and Sent hold only CRM-written mail; '1' is a virtual view, not a folder.
      await expect(caller().moveToFolder({ id: '1', folderId })).rejects.toThrow();
    }
    for (const folderId of ['11', '4', '5']) {
      await caller().moveToFolder({ id: '1', folderId });
    }
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('ignores a client-supplied assignee name', async () => {
    const spy = vi.spyOn(EmailsController.prototype, 'assignEmail').mockResolvedValue({} as any);
    await caller().assign({ id: '1', user_id: '2', assigned_to_name: 'Spoofed' });
    expect(spy).toHaveBeenCalledWith('1', '1', '2', '1', undefined, 'owner');
  });

  it('passes the list sort order through, and refuses an unknown one', async () => {
    const spy = vi.spyOn(EmailsController.prototype, 'getEmails').mockResolvedValue([] as any);
    await caller().getEmails({ campaignId: '1', folderId: '11', limit: 25, offset: 0, sort: 'oldest' });
    expect(spy).toHaveBeenCalledWith('1', '1', '1', '11', 25, 0, 'oldest');
    await caller().getEmails({ campaignId: '1', folderId: '11' });
    expect(spy).toHaveBeenLastCalledWith('1', '1', '1', '11', undefined, undefined, undefined);
    await expect(caller().getEmails({ campaignId: '1', folderId: '11', sort: 'random' as any })).rejects.toThrow();
  });

  it('caps the recipients on a draft', async () => {
    const spy = vi.spyOn(EmailsController.prototype, 'saveDraft').mockResolvedValue({} as any);
    const many = Array.from({ length: 101 }, (_, i) => `p${i}@example.com`);
    await expect(caller().saveDraft({ campaignId: '1', to: many })).rejects.toThrow();
    await expect(caller().saveDraft({ campaignId: '1', to: [], bcc: many })).rejects.toThrow();
    await expect(caller().saveDraft({ campaignId: '1', to: [`${'a'.repeat(320)}@example.com`] })).rejects.toThrow();
    await caller().saveDraft({ campaignId: '1', to: many.slice(0, 100) });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('checks recipients for do-not-contact, refusing bad addresses and more than 300', async () => {
    const spy = vi
      .spyOn(EmailsController.prototype, 'checkRecipients')
      .mockResolvedValue({ doNotContact: ['a@example.com'] });
    const result = await caller().checkRecipients({ campaignId: '1', addresses: ['A@example.com'] });
    expect(spy).toHaveBeenCalledWith('1', ['A@example.com']);
    expect(result).toEqual({ doNotContact: ['a@example.com'] });

    await expect(caller().checkRecipients({ campaignId: '1', addresses: ['not-an-email'] })).rejects.toThrow();
    const many = Array.from({ length: 301 }, (_, i) => `p${i}@example.com`);
    await expect(caller().checkRecipients({ campaignId: '1', addresses: many })).rejects.toThrow();
    await caller().checkRecipients({ campaignId: '1', addresses: many.slice(0, 300) });
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
